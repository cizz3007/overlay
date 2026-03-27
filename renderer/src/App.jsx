import { HashRouter, Route, Routes } from 'react-router-dom';

import GameOverlay from './pages/GameOverlay';
import UserDashboard from './pages/main/UserDashboard';

const App = () => {
  return (
    <HashRouter>
      <Routes>
        <Route path="/main" element={<UserDashboard />} />
        <Route path="/overlay" element={<GameOverlay />} />
        <Route path="*" element={<UserDashboard />} />
      </Routes>
    </HashRouter>
  )
}

export default App;
