import React from 'react';

// ---------------------------------------------------------
// [1] 유저 앱 화면 (설정 패널 - 일반 윈도우)
// ---------------------------------------------------------
const UserDashboard = () => {

  return (
    <div style={{ padding: 20, background: '#f0f0f0', height: '100vh' }}>
      <h2>🎛️ Stratum Control Panel</h2>
      <p>게임을 실행하고 아래 버튼을 누르세요.</p>
      <button onClick={() => console.log("Start Tracking...")} style={{ padding: '10px 20px', fontSize: 16 }}>
        🚀 Start Tracking
      </button>
    </div>
  );
}

export default UserDashboard;