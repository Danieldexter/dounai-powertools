import { useEffect, useState } from 'react';
import { PanelWindow } from './windows/PanelWindow';
import { DashboardWindow } from './windows/DashboardWindow';
import { PillWindow } from './windows/PillWindow';
import { EdgeDockWindow } from './windows/EdgeDockWindow';
import { PetWindow } from './windows/PetWindow';
import { PetStageWindow } from './windows/PetStageWindow';
import { usePowertoolsStore } from './store/usePowertoolsStore';

type Route = 'panel' | 'dashboard' | 'pet' | 'pet-stage' | 'pill' | 'dock';

function routeOf(): Route {
  const h = window.location.hash.replace(/^#\/?/, '').split('?')[0].toLowerCase();
  if (h === 'dashboard') return 'dashboard';
  if (h === 'pet-stage') return 'pet-stage';
  if (h === 'pet') return 'pet';
  if (h === 'pill') return 'pill';
  if (h === 'dock') return 'dock';
  return 'panel';
}

export default function App() {
  const [route, setRoute] = useState<Route>(routeOf);
  const ready = usePowertoolsStore((s) => s.ready);

  // 浏览器演示下通过 hash 切换窗口形态；Tauri 多窗口各自加载 #/xxx
  useEffect(() => {
    const onHash = () => setRoute(routeOf());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // 窗口形态切换时重置滚动位置
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);

  // 让样式可按窗口形态调整基准字号（宽屏看板使用更大的 16px 基准）
  useEffect(() => {
    document.documentElement.dataset.view = route;
  }, [route]);

  // 在 Tauri 下 ready 之后隐藏启动占位（页面本身透明）
  useEffect(() => {
    if (ready) document.documentElement.dataset.ready = 'true';
  }, [ready]);

  switch (route) {
    case 'dashboard':
      return <DashboardWindow />;
    case 'pet-stage':
      return <PetStageWindow />;
    case 'pet':
      return <PetWindow />;
    case 'pill':
      return <PillWindow />;
    case 'dock':
      return <EdgeDockWindow />;
    default:
      return <PanelWindow />;
  }
}