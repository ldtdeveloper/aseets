import { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, Col, Form, Input, InputNumber, Row, Segmented, Select, Space, Switch, Table, Tabs, Tag, Typography } from 'antd';
import { MailOutlined } from '@ant-design/icons';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, post, put } from '../api';
import { browserPopups, SEVERITY_COLOR } from '../components/NotificationBell';

export function NotificationsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'all';
  return (
    <>
      <div className="page-head"><h2>Notifications</h2></div>
      <Tabs activeKey={tab} onChange={(k) => setParams({ tab: k })} items={[
        { key: 'all', label: 'Notifications', children: <List /> },
        { key: 'settings', label: 'Settings', children: <Preferences /> },
      ]} />
    </>
  );
}

function List() {
  const nav = useNavigate();
  const { message } = App.useApp();
  const prefs = useGet<any>('/notifications/preferences').data;
  const [unread, setUnread] = useState('all');
  const [type, setType] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const { data, loading, reload } = useGet<any>(`/notifications?page=${page}&page_size=30${unread === 'unread' ? '&unread=true' : ''}${type ? `&type=${type}` : ''}`);
  const labels = useMemo(() => Object.fromEntries((prefs?.types ?? []).map((t: any) => [t.type, t.label])), [prefs]);
  const mark = async (body: object, ok: string) => { try { await post('/notifications/read', body); message.success(ok); setSelected([]); reload(); } catch (e) { message.error(errorText(e)); } };

  return (
    <>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Segmented value={unread} onChange={(v) => { setUnread(v as string); setPage(1); }} options={[{ value: 'all', label: 'All' }, { value: 'unread', label: `Unread${data ? ` ${data.unread}` : ''}` }]} />
          <Select allowClear placeholder="Type" style={{ width: 280 }} value={type} onChange={(v) => { setType(v); setPage(1); }}
            options={(prefs?.types ?? []).map((t: any) => ({ value: t.type, label: `${t.group}: ${t.label}` }))} />
          {selected.length > 0 && <Button onClick={() => mark({ ids: selected }, 'Marked read')}>Mark {selected.length} read</Button>}
          {selected.length > 0 && <Button onClick={() => mark({ ids: selected, unread: true }, 'Marked unread')}>Mark unread</Button>}
          {(data?.unread ?? 0) > 0 && <Button type="primary" onClick={() => mark({ all: true }, 'All read')}>Mark all read</Button>}
        </Space>
      </Card>
      <Table rowKey="id" loading={loading} dataSource={data?.rows} size="middle"
        rowSelection={{ selectedRowKeys: selected, onChange: (k) => setSelected(k as string[]) }}
        rowClassName={(n: any) => (n.read_at ? '' : 'unread-row')}
        onRow={(n: any) => ({ onClick: async () => { if (!n.read_at) await post('/notifications/read', { ids: [n.id] }).catch(() => undefined); if (n.link) nav(n.link); else reload(); }, style: { cursor: 'pointer' } })}
        pagination={{ current: page, pageSize: 30, total: data?.total, onChange: setPage, showTotal: (t) => `${t} notifications` }}
        columns={[
          { title: '', width: 18, render: (n: any) => <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: n.read_at ? '#d9d9d9' : SEVERITY_COLOR[n.severity] }} /> },
          { title: 'Notification', render: (n: any) => <><div style={{ fontWeight: n.read_at ? 400 : 600 }}>{n.title}</div>{n.body && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{n.body}</Typography.Text>}</> },
          { title: 'Type', dataIndex: 'type', responsive: ['lg'], render: (t) => <Tag>{labels[t] ?? t}</Tag> },
          { title: 'When', dataIndex: 'created_at', width: 150, render: (d) => dayjs(d).format('DD MMM HH:mm') },
          { title: '', width: 40, responsive: ['md'], render: (n: any) => (n.email_status === 'sent' ? <MailOutlined title="Also e-mailed" style={{ color: '#6B7280' }} /> : null) },
        ]} />
    </>
  );
}

function Preferences() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data, reload } = useGet<any>('/notifications/preferences');
  const [rows, setRows] = useState<any[]>([]);
  const [dirty, setDirty] = useState(false);
  const [popups, setPopups] = useState(browserPopups.get());
  useEffect(() => { if (data) { setRows(data.types); setDirty(false); } }, [data]);
  if (!data) return null;
  const set = (type: string, patch: object) => { setRows((r) => r.map((x) => (x.type === type ? { ...x, ...patch } : x))); setDirty(true); };
  const permission = 'Notification' in window ? Notification.permission : 'unsupported';

  return (
    <>
      <Card size="small" title="Pop-ups on this computer" style={{ marginBottom: 16 }}>
        <Space align="start">
          <Switch checked={popups && permission === 'granted'} disabled={permission === 'unsupported' || permission === 'denied'} onChange={async (on) => {
            if (on && Notification.permission !== 'granted') {
              const p = await Notification.requestPermission();
              if (p !== 'granted') { message.warning('The browser did not allow notifications'); return; }
            }
            browserPopups.set(on); setPopups(on);
          }} />
          <div>Show a pop-up from the browser when a new notification arrives while Parisampat is open.
            {permission === 'denied' && <div><Typography.Text type="warning">Notifications are blocked for this site in the browser's settings.</Typography.Text></div>}
          </div>
        </Space>
      </Card>
      <Card size="small" title="What to tell me" extra={<Button type="primary" disabled={!dirty} onClick={async () => {
        try { await put('/notifications/preferences', { types: rows.map(({ type, in_app, email }) => ({ type, in_app, email })) }); message.success('Saved'); reload(); }
        catch (e) { message.error(errorText(e)); }
      }}>Save</Button>}>
        {!data.email_available && <Alert type="info" showIcon style={{ marginBottom: 12 }}
          title={<>E-mail is not set up yet{can.manageConfig(user?.role) ? <> (<Link to="/settings/email">set it up</Link>)</> : ', ask your administrator'}. Your e-mail choices are kept for when it is.</>} />}
        <Table size="small" rowKey="type" dataSource={rows} pagination={false} columns={[
          { title: 'Group', dataIndex: 'group', width: 130, render: (g, r: any, i) => (i === 0 || rows[i - 1].group !== g ? <b>{g}</b> : '') },
          { title: 'Notification', dataIndex: 'label' },
          { title: 'In the app', width: 110, align: 'center', render: (r: any) => <Switch size="small" checked={r.in_app} onChange={(v) => set(r.type, { in_app: v })} /> },
          { title: <>E-mail to {data.email}</>, width: 200, align: 'center', render: (r: any) => <Switch size="small" checked={r.email} onChange={(v) => set(r.type, { email: v })} /> },
        ]} />
      </Card>
    </>
  );
}

/** Admin: SMTP server for e-mail notifications. Nothing is sent until it is switched on. */
export function EmailSettingsPage() {
  const { message } = App.useApp();
  const { data, reload } = useGet<any>('/settings/smtp');
  const [form] = Form.useForm();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => { if (data) form.setFieldsValue(data); }, [data, form]);
  if (!data) return null;
  const save = async () => {
    const v = await form.validateFields();
    try { await put('/settings/smtp', v); message.success('Saved'); reload(); return true; } catch (e) { message.error(errorText(e)); return false; }
  };
  return (
    <>
      <div className="page-head"><h2>E-mail (SMTP)</h2><Button type="primary" onClick={save}>Save</Button></div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} title="E-mail copies of notifications"
        description="When this is switched on, people get e-mails for the notification types they chose under Notifications › Settings. Nothing is sent while it is off." />
      <Form form={form} layout="vertical">
        <Card size="small">
          <Row gutter={16}>
            <Col xs={24}><Form.Item name="enabled" valuePropName="checked" label="E-mail notifications"><Switch checkedChildren="On" unCheckedChildren="Off" /></Form.Item></Col>
            <Col xs={24} md={10}><Form.Item name="host" label="SMTP server" extra="e.g. smtp.office365.com, smtp.gmail.com, or your mail relay"><Input /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="port" label="Port"><InputNumber min={1} max={65535} style={{ width: '100%' }} /></Form.Item></Col>
            <Col xs={12} md={10}><Form.Item name="secure" valuePropName="checked" label="Connection" extra="On for port 465 (SSL); off for 587 / 25 (STARTTLS if offered)"><Switch checkedChildren="SSL" unCheckedChildren="STARTTLS" /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name="username" label="User name"><Input autoComplete="off" /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name="password" label="Password" extra="Stored encrypted; leave the dots to keep it"><Input.Password autoComplete="new-password" visibilityToggle={false} /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name="from_name" label="Sender name"><Input /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name="from_email" label="Sender address" rules={[{ type: 'email' }]}><Input placeholder="noreply@yourcompany.com" /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name="app_url" label="Address of this app" extra="For the link in e-mails, e.g. https://assets.yourcompany.com"><Input /></Form.Item></Col>
          </Row>
          <Space wrap>
            <Button onClick={async () => { if (!(await save())) return; setResult(null); try { setResult(await post('/settings/smtp/test')); } catch (e) { setResult({ ok: false, message: errorText(e) }); } }}>
              Send me a test e-mail</Button>
            {data.ready ? <Tag color="green">Sending</Tag> : <Tag>Not sending</Tag>}
          </Space>
          {result && <Alert style={{ marginTop: 12 }} type={result.ok ? 'success' : 'error'} showIcon title={result.message} />}
        </Card>
      </Form>
    </>
  );
}
