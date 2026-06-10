import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import App from './App';
import { createOverlayApiMock } from './test/overlayApiMock';

describe('renderer app routes', () => {
  it('renders the control route with preload bridge mocks', async () => {
    window.location.hash = '#/main';
    window.overlayAPI = createOverlayApiMock({
      screenColor: {
        isReady: vi.fn().mockResolvedValue(false),
      },
    });

    render(<App />);

    expect(await screen.findByText('DXGI Validation')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'example.png On-Screen Pixel Test' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run Test' })).toBeDisabled();

    await waitFor(() => {
      expect(window.overlayAPI.window.setContentSize).toHaveBeenCalledWith({
        width: 1220,
        height: 980,
      });
      expect(window.overlayAPI.screenColor.isReady).toHaveBeenCalled();
    });
  });
});
