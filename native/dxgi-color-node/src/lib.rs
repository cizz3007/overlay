#![deny(clippy::all)]
#![allow(non_snake_case)]

use napi::bindgen_prelude::*;
use napi_derive::napi;

#[allow(non_snake_case)]
#[napi(object)]
pub struct DisplayInfoJs {
    pub id: String,
    pub name: String,
    pub left: i32,
    pub top: i32,
    pub width: u32,
    pub height: u32,
    pub rotation: i32,
    pub isPrimary: bool,
}

#[napi(object)]
pub struct PointJs {
    pub x: i32,
    pub y: i32,
}

#[napi(object)]
pub struct RegionJs {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[allow(non_snake_case)]
#[napi(object)]
pub struct RgbaColorJs {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
    pub hex: String,
}

#[allow(non_snake_case)]
#[napi(object)]
pub struct RawRegionCaptureJs {
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub pixelFormat: String,
    pub data: Buffer,
}

#[cfg(windows)]
mod windows_impl {
    use super::{DisplayInfoJs, PointJs, RawRegionCaptureJs, RegionJs, RgbaColorJs};
    use napi::bindgen_prelude::Buffer;
    use parking_lot::Mutex;
    use std::collections::HashMap;
    use std::sync::OnceLock;
    use windows::core::{Error as WinError, Interface};
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11_BOX, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ,
        D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
        D3D11_USAGE_STAGING, D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext,
        ID3D11Texture2D,
    };
    use windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC;
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_NOT_FOUND, DXGI_ERROR_WAIT_TIMEOUT,
        DXGI_OUTDUPL_FRAME_INFO, IDXGIAdapter, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput,
        IDXGIOutput1, IDXGIOutputDuplication, IDXGIResource,
    };
    use windows::Win32::UI::HiDpi::{
        SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };

    static SESSION_MAP: OnceLock<Mutex<HashMap<String, DuplicationSession>>> = OnceLock::new();
    static DPI_INIT: OnceLock<()> = OnceLock::new();

    /// Upper bounds for a single sample/capture request. The crate is built with
    /// `panic = "abort"`, so an unchecked `vec!`/slice index on a pathological
    /// region would abort the whole Electron process; reject such requests early.
    const MAX_CAPTURE_DIMENSION: u32 = 16_384;
    const MAX_CAPTURE_BYTES: u64 = 256 * 1024 * 1024;

    fn sessions() -> &'static Mutex<HashMap<String, DuplicationSession>> {
        SESSION_MAP.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn ensure_dpi_awareness() {
        DPI_INIT.get_or_init(|| unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        });
    }

    #[derive(Clone)]
    struct OutputBinding {
        id: String,
        name: String,
        left: i32,
        top: i32,
        width: u32,
        height: u32,
        rotation: i32,
        is_primary: bool,
        adapter: IDXGIAdapter1,
        output: IDXGIOutput1,
    }

    impl OutputBinding {
        fn contains_region(&self, region: &RegionJs) -> bool {
            let Some(right) = region.x.checked_add(region.width as i32) else {
                return false;
            };
            let Some(bottom) = region.y.checked_add(region.height as i32) else {
                return false;
            };
            let display_right = self.left + self.width as i32;
            let display_bottom = self.top + self.height as i32;
            region.x >= self.left
                && region.y >= self.top
                && right <= display_right
                && bottom <= display_bottom
        }

        fn to_js(&self) -> DisplayInfoJs {
            DisplayInfoJs {
                id: self.id.clone(),
                name: self.name.clone(),
                left: self.left,
                top: self.top,
                width: self.width,
                height: self.height,
                rotation: self.rotation,
                isPrimary: self.is_primary,
            }
        }
    }

    struct StagingTexture {
        width: u32,
        height: u32,
        format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT,
        texture: ID3D11Texture2D,
    }

    struct DuplicationSession {
        binding: OutputBinding,
        device: ID3D11Device,
        context: ID3D11DeviceContext,
        duplication: IDXGIOutputDuplication,
        cached_frame: Option<ID3D11Texture2D>,
        roi_texture: Option<StagingTexture>,
    }

    struct MappedTexture {
        context: ID3D11DeviceContext,
        texture: ID3D11Texture2D,
        mapped: D3D11_MAPPED_SUBRESOURCE,
    }

    fn texture_desc(texture: &ID3D11Texture2D) -> D3D11_TEXTURE2D_DESC {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe {
            texture.GetDesc(&mut desc);
        }
        desc
    }

    impl MappedTexture {
        fn row_pitch(&self) -> usize {
            self.mapped.RowPitch as usize
        }

        unsafe fn row(&self, row_index: usize, width: usize) -> &[u8] {
            let offset = row_index * self.row_pitch();
            let ptr = (self.mapped.pData as *const u8).add(offset);
            std::slice::from_raw_parts(ptr, width * 4)
        }
    }

    impl Drop for MappedTexture {
        fn drop(&mut self) {
            unsafe {
                self.context.Unmap(&self.texture, 0);
            }
        }
    }

    impl DuplicationSession {
        fn new(binding: OutputBinding) -> Result<Self, WinError> {
            let adapter: IDXGIAdapter = binding.adapter.cast()?;
            let mut device = None;
            let mut context = None;

            unsafe {
                D3D11CreateDevice(
                    Some(&adapter),
                    D3D_DRIVER_TYPE_UNKNOWN,
                    None,
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                )?;
            }

            let device = device.ok_or_else(|| WinError::from_win32())?;
            let context = context.ok_or_else(|| WinError::from_win32())?;
            let duplication = unsafe { binding.output.DuplicateOutput(&device)? };

            Ok(Self {
                binding,
                device,
                context,
                duplication,
                cached_frame: None,
                roi_texture: None,
            })
        }

        fn recreate_duplication(&mut self) -> Result<(), WinError> {
            self.duplication = unsafe { self.binding.output.DuplicateOutput(&self.device)? };
            Ok(())
        }

        fn ensure_latest_frame(&mut self) -> Result<(), WinError> {
            ensure_dpi_awareness();

            match self.acquire_frame_once(0) {
                Ok(()) => Ok(()),
                Err(error) if error.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                    if self.cached_frame.is_some() {
                        Ok(())
                    } else {
                        self.acquire_frame_once(16)
                    }
                }
                Err(error) if error.code() == DXGI_ERROR_ACCESS_LOST => {
                    self.recreate_duplication()?;
                    self.acquire_frame_once(16)
                }
                Err(error) => Err(error),
            }
        }

        fn acquire_frame_once(&mut self, timeout_ms: u32) -> Result<(), WinError> {
            let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut desktop_resource: Option<IDXGIResource> = None;

            unsafe {
                self.duplication
                    .AcquireNextFrame(timeout_ms, &mut frame_info, &mut desktop_resource)?;
            }

            let capture_result = (|| -> Result<(), WinError> {
                let resource = desktop_resource.ok_or_else(WinError::from_win32)?;
                let frame_texture: ID3D11Texture2D = resource.cast()?;
                self.copy_frame_to_cache(&frame_texture)
            })();

            let release_result = unsafe { self.duplication.ReleaseFrame() };

            capture_result?;
            release_result?;
            Ok(())
        }

        fn copy_frame_to_cache(&mut self, frame_texture: &ID3D11Texture2D) -> Result<(), WinError> {
            let frame_desc = texture_desc(frame_texture);
            let cache_needs_rebuild = match self.cached_frame.as_ref() {
                Some(texture) => {
                    let desc = texture_desc(texture);
                    desc.Width != frame_desc.Width
                        || desc.Height != frame_desc.Height
                        || desc.Format != frame_desc.Format
                }
                None => true,
            };

            if cache_needs_rebuild {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: frame_desc.Width,
                    Height: frame_desc.Height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: frame_desc.Format,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: 0,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };

                let mut texture = None;
                unsafe {
                    self.device
                        .CreateTexture2D(&desc, None, Some(&mut texture))?;
                }
                self.cached_frame = texture;
            }

            let cached_frame = self.cached_frame.as_ref().ok_or_else(WinError::from_win32)?;
            unsafe {
                self.context.CopyResource(cached_frame, frame_texture);
            }
            Ok(())
        }

        fn ensure_roi_texture(
            &mut self,
            width: u32,
            height: u32,
        ) -> Result<&ID3D11Texture2D, WinError> {
            let frame_desc =
                texture_desc(self.cached_frame.as_ref().ok_or_else(WinError::from_win32)?);
            let rebuild = match self.roi_texture.as_ref() {
                Some(existing) => {
                    existing.width != width
                        || existing.height != height
                        || existing.format != frame_desc.Format
                }
                None => true,
            };

            if rebuild {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: frame_desc.Format,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    MiscFlags: 0,
                };

                let mut texture = None;
                unsafe {
                    self.device
                        .CreateTexture2D(&desc, None, Some(&mut texture))?;
                }
                self.roi_texture = texture.map(|texture| StagingTexture {
                    width,
                    height,
                    format: frame_desc.Format,
                    texture,
                });
            }

            let roi_texture = self.roi_texture.as_ref().ok_or_else(WinError::from_win32)?;
            Ok(&roi_texture.texture)
        }

        fn copy_region_to_staging(&mut self, region: &RegionJs) -> Result<ID3D11Texture2D, WinError> {
            self.ensure_latest_frame()?;

            let local_x = (region.x - self.binding.left) as u32;
            let local_y = (region.y - self.binding.top) as u32;
            let roi_texture = self.ensure_roi_texture(region.width, region.height)?.clone();
            let cached_frame = self
                .cached_frame
                .as_ref()
                .ok_or_else(WinError::from_win32)?
                .clone();

            let src_box = D3D11_BOX {
                left: local_x,
                top: local_y,
                front: 0,
                right: local_x + region.width,
                bottom: local_y + region.height,
                back: 1,
            };

            unsafe {
                self.context.CopySubresourceRegion(
                    &roi_texture,
                    0,
                    0,
                    0,
                    0,
                    &cached_frame,
                    0,
                    Some(&src_box),
                );
            }

            Ok(roi_texture)
        }

        fn map_texture(&self, texture: &ID3D11Texture2D) -> Result<MappedTexture, WinError> {
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            unsafe {
                self.context
                    .Map(texture, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            }

            Ok(MappedTexture {
                context: self.context.clone(),
                texture: texture.clone(),
                mapped,
            })
        }
    }

    fn find_output_for_region(region: &RegionJs) -> Result<OutputBinding, WinError> {
        let outputs = enumerate_outputs()?;
        outputs
            .into_iter()
            .find(|output| output.contains_region(region))
            .ok_or_else(WinError::from_win32)
    }

    fn get_or_create_session(binding: OutputBinding) -> Result<parking_lot::MutexGuard<'static, HashMap<String, DuplicationSession>>, WinError> {
        let mut sessions = sessions().lock();
        if !sessions.contains_key(&binding.id) {
            sessions.insert(binding.id.clone(), DuplicationSession::new(binding)?);
        }
        Ok(sessions)
    }

    fn enumerate_outputs() -> Result<Vec<OutputBinding>, WinError> {
        ensure_dpi_awareness();

        let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1()? };
        let mut outputs = Vec::new();
        let mut adapter_index = 0;

        loop {
            let adapter = match unsafe { factory.EnumAdapters1(adapter_index) } {
                Ok(adapter) => adapter,
                Err(error) if error.code() == DXGI_ERROR_NOT_FOUND => break,
                Err(error) => return Err(error),
            };

            let mut output_index = 0;
            loop {
                let output: IDXGIOutput = match unsafe { adapter.EnumOutputs(output_index) } {
                    Ok(output) => output,
                    Err(error) if error.code() == DXGI_ERROR_NOT_FOUND => break,
                    Err(error) => return Err(error),
                };

                let output1: IDXGIOutput1 = output.cast()?;
                let desc = unsafe { output.GetDesc()? };
                if !desc.AttachedToDesktop.as_bool() {
                    output_index += 1;
                    continue;
                }

                let rect = desc.DesktopCoordinates;
                let width = (rect.right - rect.left).max(0) as u32;
                let height = (rect.bottom - rect.top).max(0) as u32;
                if width == 0 || height == 0 {
                    output_index += 1;
                    continue;
                }

                let name = wide_string(&desc.DeviceName);
                outputs.push(OutputBinding {
                    id: name.clone(),
                    name,
                    left: rect.left,
                    top: rect.top,
                    width,
                    height,
                    rotation: desc.Rotation.0,
                    is_primary: rect.left == 0 && rect.top == 0,
                    adapter: adapter.clone(),
                    output: output1,
                });

                output_index += 1;
            }

            adapter_index += 1;
        }

        Ok(outputs)
    }

    fn wide_string(wide: &[u16]) -> String {
        let len = wide.iter().position(|&value| value == 0).unwrap_or(wide.len());
        String::from_utf16_lossy(&wide[..len])
    }

    fn validate_region(region: &RegionJs) -> napi::Result<()> {
        if region.width == 0 || region.height == 0 {
            return Err(napi::Error::from_reason("region width/height must be > 0"));
        }
        if region.width > MAX_CAPTURE_DIMENSION || region.height > MAX_CAPTURE_DIMENSION {
            return Err(napi::Error::from_reason(format!(
                "region {}x{} exceeds max dimension {MAX_CAPTURE_DIMENSION}",
                region.width, region.height
            )));
        }
        let bytes = (region.width as u64)
            .checked_mul(region.height as u64)
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or_else(|| napi::Error::from_reason("region byte size overflow"))?;
        if bytes > MAX_CAPTURE_BYTES {
            return Err(napi::Error::from_reason(format!(
                "region requires {bytes} bytes, exceeds cap {MAX_CAPTURE_BYTES}"
            )));
        }
        Ok(())
    }

    fn to_napi_error(error: WinError, context: &str) -> napi::Error {
        napi::Error::from_reason(format!("{context}: {error}"))
    }

    fn color_to_hex(r: u8, g: u8, b: u8) -> String {
        format!("#{r:02X}{g:02X}{b:02X}")
    }

    pub fn init() -> bool {
        ensure_dpi_awareness();
        true
    }

    pub fn list_displays() -> napi::Result<Vec<DisplayInfoJs>> {
        let outputs = enumerate_outputs().map_err(|error| to_napi_error(error, "DXGI output enumeration failed"))?;
        Ok(outputs.into_iter().map(|output| output.to_js()).collect())
    }

    pub fn release_sessions() {
        sessions().lock().clear();
    }

    pub fn sample_point(point: PointJs) -> napi::Result<RgbaColorJs> {
        let region = RegionJs {
            x: point.x,
            y: point.y,
            width: 1,
            height: 1,
        };
        let capture = capture_region_raw(region)?;
        let data = capture.data.as_ref();
        if data.len() < 4 {
            return Err(napi::Error::from_reason(
                "DXGI sample returned insufficient pixel data",
            ));
        }
        Ok(RgbaColorJs {
            r: data[0],
            g: data[1],
            b: data[2],
            a: data[3],
            hex: color_to_hex(data[0], data[1], data[2]),
        })
    }

    pub fn sample_average_color(region: RegionJs) -> napi::Result<RgbaColorJs> {
        validate_region(&region)?;
        let binding = find_output_for_region(&region)
            .map_err(|error| to_napi_error(error, "No display contains the requested region"))?;
        let mut sessions = get_or_create_session(binding.clone())
            .map_err(|error| to_napi_error(error, "DXGI session creation failed"))?;
        let session = sessions
            .get_mut(&binding.id)
            .ok_or_else(|| napi::Error::from_reason("DXGI session missing"))?;
        let roi = session
            .copy_region_to_staging(&region)
            .map_err(|error| to_napi_error(error, "DXGI region copy failed"))?;
        let mapped = session
            .map_texture(&roi)
            .map_err(|error| to_napi_error(error, "DXGI texture map failed"))?;

        let width = region.width as usize;
        let height = region.height as usize;
        let mut r_sum = 0u64;
        let mut g_sum = 0u64;
        let mut b_sum = 0u64;
        let mut a_sum = 0u64;

        for row_index in 0..height {
            let row = unsafe { mapped.row(row_index, width) };
            for pixel in row.chunks_exact(4) {
                b_sum += pixel[0] as u64;
                g_sum += pixel[1] as u64;
                r_sum += pixel[2] as u64;
                a_sum += pixel[3] as u64;
            }
        }

        let count = ((width * height) as u64).max(1);
        let r = (r_sum / count) as u8;
        let g = (g_sum / count) as u8;
        let b = (b_sum / count) as u8;
        let a = (a_sum / count) as u8;

        Ok(RgbaColorJs {
            r,
            g,
            b,
            a,
            hex: color_to_hex(r, g, b),
        })
    }

    pub fn capture_region_raw(region: RegionJs) -> napi::Result<RawRegionCaptureJs> {
        validate_region(&region)?;
        let binding = find_output_for_region(&region)
            .map_err(|error| to_napi_error(error, "No display contains the requested region"))?;
        let mut sessions = get_or_create_session(binding.clone())
            .map_err(|error| to_napi_error(error, "DXGI session creation failed"))?;
        let session = sessions
            .get_mut(&binding.id)
            .ok_or_else(|| napi::Error::from_reason("DXGI session missing"))?;
        let roi = session
            .copy_region_to_staging(&region)
            .map_err(|error| to_napi_error(error, "DXGI region copy failed"))?;
        let mapped = session
            .map_texture(&roi)
            .map_err(|error| to_napi_error(error, "DXGI texture map failed"))?;

        let width = region.width as usize;
        let height = region.height as usize;
        let stride = width * 4;
        let mut rgba = vec![0u8; stride * height];

        for row_index in 0..height {
            let src_row = unsafe { mapped.row(row_index, width) };
            let dst_row = &mut rgba[row_index * stride..(row_index + 1) * stride];
            for (src, dst) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
                dst[0] = src[2];
                dst[1] = src[1];
                dst[2] = src[0];
                dst[3] = src[3];
            }
        }

        Ok(RawRegionCaptureJs {
            width: region.width,
            height: region.height,
            stride: stride as u32,
            pixelFormat: "rgba".to_owned(),
            data: Buffer::from(rgba),
        })
    }
}

#[cfg(windows)]
#[napi(js_name = "init")]
pub fn init() -> bool {
    windows_impl::init()
}

#[cfg(not(windows))]
#[napi(js_name = "init")]
pub fn init() -> bool {
    false
}

#[cfg(windows)]
#[napi(js_name = "listDisplays")]
pub fn list_displays() -> napi::Result<Vec<DisplayInfoJs>> {
    windows_impl::list_displays()
}

#[cfg(not(windows))]
#[napi(js_name = "listDisplays")]
pub fn list_displays() -> napi::Result<Vec<DisplayInfoJs>> {
    Err(napi::Error::from_reason("dxgi-color-node requires Windows"))
}

#[cfg(windows)]
#[napi(js_name = "samplePoint")]
pub fn sample_point(point: PointJs) -> napi::Result<RgbaColorJs> {
    windows_impl::sample_point(point)
}

#[cfg(not(windows))]
#[napi(js_name = "samplePoint")]
pub fn sample_point(_point: PointJs) -> napi::Result<RgbaColorJs> {
    Err(napi::Error::from_reason("dxgi-color-node requires Windows"))
}

#[cfg(windows)]
#[napi(js_name = "sampleAverageColor")]
pub fn sample_average_color(region: RegionJs) -> napi::Result<RgbaColorJs> {
    windows_impl::sample_average_color(region)
}

#[cfg(not(windows))]
#[napi(js_name = "sampleAverageColor")]
pub fn sample_average_color(_region: RegionJs) -> napi::Result<RgbaColorJs> {
    Err(napi::Error::from_reason("dxgi-color-node requires Windows"))
}

#[cfg(windows)]
#[napi(js_name = "captureRegionRaw")]
pub fn capture_region_raw(region: RegionJs) -> napi::Result<RawRegionCaptureJs> {
    windows_impl::capture_region_raw(region)
}

#[cfg(not(windows))]
#[napi(js_name = "captureRegionRaw")]
pub fn capture_region_raw(_region: RegionJs) -> napi::Result<RawRegionCaptureJs> {
    Err(napi::Error::from_reason("dxgi-color-node requires Windows"))
}

#[cfg(windows)]
#[napi(js_name = "releaseSessions")]
pub fn release_sessions() {
    windows_impl::release_sessions();
}

#[cfg(not(windows))]
#[napi(js_name = "releaseSessions")]
pub fn release_sessions() {}
