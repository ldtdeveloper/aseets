import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App as AntApp, ConfigProvider } from 'antd';
import enGB from 'antd/locale/en_GB';
import { AuthProvider } from './auth';
import { App } from './App';
import '@fontsource/poppins/500.css';
import '@fontsource/poppins/600.css';
import '@fontsource/tiro-devanagari-sanskrit/400.css';
import './styles.css';
import { BRAND } from './components/Logo';

/** Parisampat theme: indigo for actions and text, saffron as accent, teal / gold / rose for success / warning / error. */
const theme = {
  token: {
    colorPrimary: BRAND.indigo, colorInfo: BRAND.indigo, colorLink: '#2E3D8F',
    colorSuccess: BRAND.teal, colorWarning: BRAND.gold, colorError: BRAND.rose,
    fontFamily: "Poppins, -apple-system, 'Segoe UI', Roboto, 'Noto Sans Devanagari', sans-serif",
    borderRadius: 8, colorBgLayout: '#F6F5F2',
  },
  components: {
    Layout: { siderBg: BRAND.indigo, headerBg: '#FFFFFF', bodyBg: '#F6F5F2' },
    Menu: {
      darkItemBg: BRAND.indigo, darkSubMenuItemBg: BRAND.indigo, darkItemColor: 'rgba(255,255,255,0.78)', darkItemHoverColor: '#FFFFFF',
      darkItemHoverBg: 'rgba(255,255,255,0.08)', darkItemSelectedBg: 'rgba(242,140,40,0.18)', darkItemSelectedColor: '#FFFFFF',
      darkDividerColor: 'rgba(255,255,255,0.12)',
    },
    Tabs: { inkBarColor: BRAND.saffron, itemSelectedColor: BRAND.indigo, itemHoverColor: '#2E3D8F' },
    Progress: { defaultColor: BRAND.saffron },
    Segmented: { itemSelectedColor: BRAND.indigo },
    Slider: { trackBg: BRAND.saffron, trackHoverBg: '#D97A1A', handleColor: BRAND.saffron, handleActiveColor: '#D97A1A', dotActiveBorderColor: BRAND.saffron },
    Switch: { colorPrimary: BRAND.teal, colorPrimaryHover: '#0B6E70' },
  },
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={enGB} theme={theme}>
      <AntApp>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);
