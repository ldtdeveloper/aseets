import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { errorText } from '../api';
import { Logo } from '../components/Logo';

export function LoginPage() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="login-bg">
      <Card className="login-card">
        <div style={{ display: 'flex', justifyContent: 'center', margin: '4px 0 22px' }}><Logo variant="large" /></div>
        <Typography.Paragraph type="secondary" style={{ textAlign: 'center' }}>Sign in to manage your assets.</Typography.Paragraph>
        {err && <Alert type="error" title={err} style={{ marginBottom: 16 }} />}
        <Form layout="vertical" onFinish={async (v) => {
          setBusy(true); setErr('');
          try { await login(v.email, v.password); nav('/'); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
        }}>
          <Form.Item name="email" label="Email" rules={[{ required: true }]}><Input autoFocus autoComplete="username" /></Form.Item>
          <Form.Item name="password" label="Password" rules={[{ required: true }]}><Input.Password autoComplete="current-password" /></Form.Item>
          <Button type="primary" htmlType="submit" block loading={busy}>Sign in</Button>
        </Form>
      </Card>
    </div>
  );
}
