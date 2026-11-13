import { Layout, Menu, Dropdown, Avatar, Spin, Typography, Button } from 'antd';
import {
  DashboardOutlined, AppstoreOutlined, ScanOutlined, SettingOutlined, EnvironmentOutlined,
  TeamOutlined, ApartmentOutlined, LogoutOutlined, ToolOutlined, ScheduleOutlined, CalculatorOutlined, BarChartOutlined,
  BankOutlined, ApiOutlined, GlobalOutlined, HistoryOutlined, AimOutlined, AlertOutlined, FieldTimeOutlined, WifiOutlined,
  MenuFoldOutlined, MenuUnfoldOutlined, MailOutlined,
} from '@ant-design/icons';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { BRAND, Logo, LogoMark } from './components/Logo';
import { useAuth } from './auth';
import { can, ROLE_LABEL } from './api';
import { LoginPage } from './pages/Login';
import { NotificationBell } from './components/NotificationBell';
import { EmailSettingsPage, NotificationsPage } from './pages/Notifications';
import { DashboardPage } from './pages/Dashboard';
import { AssetsPage } from './pages/Assets';
import { AssetFormPage } from './pages/AssetForm';
import { AssetDetailPage } from './pages/AssetDetail';
import { CategoriesPage } from './pages/Categories';
import { CategoryDetailPage } from './pages/CategoryDetail';
import { LocationsPage } from './pages/Locations';
import { DepartmentsPage } from './pages/Departments';
import { UsersPage } from './pages/Users';
import { ScanPage } from './pages/Scan';
import { LabelsPage } from './pages/Labels';
import { WorkOrdersPage } from './pages/WorkOrders';
import { WorkOrderDetailPage } from './pages/WorkOrderDetail';
import { MaintenancePlansPage } from './pages/MaintenancePlans';
import { DepreciationPage } from './pages/Depreciation';
import { FinanceReportsPage } from './pages/FinanceReports';
import { FinanceSettingsPage } from './pages/FinanceSettings';
import { IntegrationsPage } from './pages/Integrations';
import { FleetLivePage } from './pages/FleetLive';
import { FleetHistoryPage } from './pages/FleetHistory';
import { GeofencesPage } from './pages/Geofences';
import { FleetAlertsPage, FleetUtilisationPage } from './pages/FleetAlerts';
import { TelematicsSettingsPage } from './pages/TelematicsSettings';

export function App() {
  const { user, loading, logout } = useAuth();
  // start closed on phones and tablets (antd's lg breakpoint), so the menu does not slide shut on every load
  // start closed on phones and tablets (antd's lg breakpoint); on desktop remember whether the menu was folded
  const [narrow, setNarrow] = useState(() => window.innerWidth < 992);
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem('ps_menu_folded') === '1'; } catch { return false; } });
  const [open, setOpen] = useState(false);
  const collapsed = narrow ? !open : folded;
  const toggle = () => {
    if (narrow) return setOpen((o) => !o);
    setFolded((f) => { try { localStorage.setItem('ps_menu_folded', f ? '0' : '1'); } catch { /* private mode */ } return !f; });
  };
  const nav = useNavigate();
  const loc = useLocation();
  if (loading) return <Spin style={{ marginTop: 120, width: '100%' }} />;
  if (!user) return <Routes><Route path="*" element={<LoginPage />} /></Routes>;
  if (loc.pathname === '/labels') return <LabelsPage />;

  const items = [
    { key: '/', icon: <DashboardOutlined />, label: 'Dashboard' },
    { key: '/assets', icon: <AppstoreOutlined />, label: 'Assets' },
    { key: '/scan', icon: <ScanOutlined />, label: 'Scan tag' },
    { key: '/work-orders', icon: <ToolOutlined />, label: user.role === 'employee' ? 'My requests' : 'Work orders' },
    ...(user.role !== 'employee' ? [{ key: '/maintenance-plans', icon: <ScheduleOutlined />, label: 'Maintenance plans' }] : []),
    ...(can.viewFleet(user.role) ? [
      { type: 'divider' as const },
      { key: '/fleet', icon: <GlobalOutlined />, label: 'Live map' },
      { key: '/fleet/history', icon: <HistoryOutlined />, label: 'Trip history' },
      { key: '/fleet/geofences', icon: <AimOutlined />, label: 'Geofences' },
      { key: '/fleet/alerts', icon: <AlertOutlined />, label: 'GPS alerts' },
      { key: '/fleet/utilisation', icon: <FieldTimeOutlined />, label: 'Utilisation' },
      ...(can.manageFleet(user.role) ? [{ key: '/settings/telematics', icon: <WifiOutlined />, label: 'GPS settings' }] : []),
    ] : []),
    ...(can.viewFinance(user.role) ? [
      { type: 'divider' as const },
      { key: '/depreciation', icon: <CalculatorOutlined />, label: 'Depreciation' },
      { key: '/finance-reports', icon: <BarChartOutlined />, label: 'Finance reports' },
      { key: '/settings/finance', icon: <BankOutlined />, label: 'Finance settings' },
      ...(can.manageFinance(user.role) ? [{ key: '/settings/integrations', icon: <ApiOutlined />, label: 'Integrations' }] : []),
    ] : []),
    ...(user.role !== 'employee' ? [
      { type: 'divider' as const },
      { key: '/categories', icon: <SettingOutlined />, label: 'Categories' },
      { key: '/locations', icon: <EnvironmentOutlined />, label: 'Locations' },
      { key: '/departments', icon: <ApartmentOutlined />, label: 'Departments' },
    ] : []),
    ...(can.manageConfig(user.role) ? [{ key: '/users', icon: <TeamOutlined />, label: 'Users' }, { key: '/settings/email', icon: <MailOutlined />, label: 'E-mail (SMTP)' }] : []),
  ];
  const selected = loc.pathname.startsWith('/settings/') ? loc.pathname
    : loc.pathname.startsWith('/fleet/') ? '/fleet/' + loc.pathname.split('/')[2] : '/' + (loc.pathname.split('/')[1] ?? '');

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Sider breakpoint="lg" collapsedWidth={narrow ? 0 : 72} theme="dark" width={232} className="no-print app-sider"
        collapsible trigger={null} collapsed={collapsed} onBreakpoint={(b) => { setNarrow(b); setOpen(false); }}>
        <div style={{ padding: collapsed ? '16px 0 12px' : '18px 20px 14px', display: 'flex', justifyContent: collapsed ? 'center' : 'flex-start' }}>
          <Link to="/" aria-label="Parisampat home">{collapsed ? <LogoMark size={36} base="#FFFFFF" /> : <Logo inverse />}</Link>
        </div>
        <Menu theme="dark" mode="inline" selectedKeys={[selected]} items={items} onClick={(e) => { nav(e.key); if (narrow) setOpen(false); }} style={{ borderInlineEnd: 0 }} />
      </Layout.Sider>
      {narrow && open && <div className="menu-backdrop no-print" onClick={() => setOpen(false)} aria-hidden />}
      <Layout>
        <Layout.Header className="no-print app-header" style={{ padding: '0 16px 0 8px', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button type="text" className="menu-toggle" onClick={toggle} aria-label={collapsed ? 'Open menu' : 'Close menu'}
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} />
          {narrow && <Link to="/" aria-label="Parisampat home" className="header-logo"><Logo /></Link>}
          <span style={{ flex: 1 }} />
          <NotificationBell />
          <Dropdown menu={{ items: [{ key: 'out', icon: <LogoutOutlined />, label: 'Sign out', onClick: () => { logout(); nav('/login'); } }] }}>
            <span style={{ cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'center' }}>
              <Avatar style={{ background: BRAND.saffron, color: BRAND.indigo, fontWeight: 600 }}>{user.name[0]}</Avatar>
              <span className="header-user-text" style={{ lineHeight: 1.2 }}>
                <div style={{ color: '#FFFFFF', fontWeight: 500 }}>{user.name}</div>
                <Typography.Text style={{ fontSize: 12, color: '#D7F0EF' }}>{ROLE_LABEL[user.role]}</Typography.Text>
              </span>
            </span>
          </Dropdown>
        </Layout.Header>
        <Layout.Content style={{ padding: 24 }}>
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/assets" element={<AssetsPage />} />
            <Route path="/assets/new" element={<AssetFormPage />} />
            <Route path="/assets/:id" element={<AssetDetailPage />} />
            <Route path="/assets/:id/edit" element={<AssetFormPage />} />
            <Route path="/scan" element={<ScanPage />} />
            <Route path="/work-orders" element={<WorkOrdersPage />} />
            <Route path="/work-orders/:id" element={<WorkOrderDetailPage />} />
            <Route path="/maintenance-plans" element={<MaintenancePlansPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/settings/email" element={<EmailSettingsPage />} />
            <Route path="/fleet" element={<FleetLivePage />} />
            <Route path="/fleet/history" element={<FleetHistoryPage />} />
            <Route path="/fleet/history/:id" element={<FleetHistoryPage />} />
            <Route path="/fleet/geofences" element={<GeofencesPage />} />
            <Route path="/fleet/alerts" element={<FleetAlertsPage />} />
            <Route path="/fleet/utilisation" element={<FleetUtilisationPage />} />
            <Route path="/settings/telematics" element={<TelematicsSettingsPage />} />
            <Route path="/depreciation" element={<DepreciationPage />} />
            <Route path="/finance-reports" element={<FinanceReportsPage />} />
            <Route path="/settings/finance" element={<FinanceSettingsPage />} />
            <Route path="/settings/integrations" element={<IntegrationsPage />} />
            <Route path="/categories" element={<CategoriesPage />} />
            <Route path="/categories/:id" element={<CategoryDetailPage />} />
            <Route path="/locations" element={<LocationsPage />} />
            <Route path="/departments" element={<DepartmentsPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
