import { useEffect, useState } from 'react';
import { Alert, App, Button, Card, Checkbox, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Switch, Table, Tag, TimePicker, Typography } from 'antd';
import { CopyOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, post, put } from '../api';
import { AssetPicker } from '../components/AssetPicker';
import { FLEET_STATUS } from '../components/FleetMap';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function TelematicsSettingsPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data, reload } = useGet<any>('/settings/telematics');
  const [form] = Form.useForm();
  const edit = can.manageFleet(user?.role);
  useEffect(() => {
    if (data) form.setFieldsValue({ ...data, hours: [dayjs(data.work_start, 'HH:mm'), dayjs(data.work_end, 'HH:mm')] });
  }, [data, form]);
  if (!data) return null;
  return (
    <>
      <div className="page-head"><h2>GPS settings</h2></div>
      <Form form={form} layout="vertical" disabled={!edit} onFinish={async ({ hours, ...v }) => {
        try {
          await put('/settings/telematics', { ...v, work_start: hours[0].format('HH:mm'), work_end: hours[1].format('HH:mm') });
          message.success('Saved'); reload();
        } catch (e) { message.error(errorText(e)); }
      }}>
        <Card size="small" title="Alerts and working hours" style={{ marginBottom: 16 }}>
          <Row gutter={16}>
            <Col xs={12} md={4}><Form.Item name="overspeed_kmh" label="Speed limit"><InputNumber min={5} max={300} addonAfter="km/h" style={{ width: '100%' }} /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="idle_minutes" label="Idling alert after"><InputNumber min={1} max={600} addonAfter="min" style={{ width: '100%' }} /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="offline_minutes" label="Offline after"><InputNumber min={5} max={10080} addonAfter="min" style={{ width: '100%' }} /></Form.Item></Col>
            <Col xs={12} md={5}><Form.Item name="hours" label="Working hours"><TimePicker.RangePicker format="HH:mm" minuteStep={15} allowClear={false} /></Form.Item></Col>
            <Col xs={24} md={7}><Form.Item name="work_days" label="Working days"><Checkbox.Group options={DAYS.map((d, i) => ({ value: i + 1, label: d }))} /></Form.Item></Col>
            <Col xs={24} md={6}><Form.Item name="timezone" label="Time zone"><Select showSearch options={Intl.supportedValuesOf('timeZone').map((z) => ({ value: z, label: z }))} /></Form.Item></Col>
            <Col xs={24} md={9}><Form.Item name="update_meters" valuePropName="checked" label="Meters" extra="Odometer and engine hours from GPS update the asset (every 6 hours), which drives maintenance plans and units-of-production depreciation">
              <Switch checkedChildren="From GPS" unCheckedChildren="Manual" /></Form.Item></Col>
            <Col xs={24} md={9}><Form.Item name="simulator_enabled" valuePropName="checked" label="Simulator" extra="Simulated trackers report every 30 seconds while this is on">
              <Switch checkedChildren="Running" unCheckedChildren="Stopped" /></Form.Item></Col>
          </Row>
          {edit && <Button type="primary" htmlType="submit">Save</Button>}
        </Card>
      </Form>
      <Sources edit={edit} />
      <Devices edit={edit} />
    </>
  );
}

function Sources({ edit }: { edit: boolean }) {
  const { message, modal } = App.useApp();
  const { data, reload } = useGet<any[]>('/telematics/sources');
  const [name, setName] = useState('');
  const url = `${window.location.origin}/api/telematics/ingest`;
  return (
    <Card size="small" title="Providers and API keys" style={{ marginBottom: 16 }} extra={edit && (
      <Space.Compact>
        <Input placeholder="Provider name, e.g. Fleetx" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 220 }} />
        <Button icon={<PlusOutlined />} disabled={!name.trim()} onClick={async () => {
          try {
            const r = await post('/telematics/sources', { name });
            setName(''); reload();
            modal.success({ title: 'API key created', width: 560, content: (
              <>
                <Typography.Paragraph>Copy it now; it is not shown again.</Typography.Paragraph>
                <Typography.Paragraph copyable={{ icon: <CopyOutlined /> }} code>{r.api_key}</Typography.Paragraph>
              </>
            ) });
          } catch (e) { message.error(errorText(e)); }
        }}>New API key</Button>
      </Space.Compact>
    )}>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        Your GPS provider (or a gateway) sends positions to <Typography.Text code copyable>{url}</Typography.Text> with the header <Typography.Text code>x-api-key</Typography.Text>.
        Body: <Typography.Text code>{'{"positions":[{"device_id":"IMEI","ts":"2026-11-12T10:15:00Z","lat":18.52,"lng":73.85,"speed_kmh":42,"ignition":true,"odometer_km":84250,"engine_hours":6123.4}]}'}</Typography.Text>.
        New device IDs appear below for linking to an asset.
      </Typography.Paragraph>
      <Table size="small" rowKey="id" dataSource={data} pagination={false} columns={[
        { title: 'Name', dataIndex: 'name' },
        { title: 'Kind', dataIndex: 'kind', render: (k) => (k === 'simulator' ? <Tag color="purple">Simulator</Tag> : 'API') },
        { title: 'Key', dataIndex: 'key_prefix', render: (p) => (p ? <Typography.Text code>{p}…</Typography.Text> : '-') },
        { title: 'Devices', dataIndex: 'devices', align: 'right' },
        { title: 'Last data', dataIndex: 'last_used_at', render: (d) => (d ? dayjs(d).format('DD MMM HH:mm') : '-') },
        { title: 'Active', render: (s: any) => (s.kind === 'generic'
          ? <Switch size="small" disabled={!edit} checked={s.active} onChange={(v) => put(`/telematics/sources/${s.id}`, { active: v }).then(reload).catch((e) => message.error(errorText(e)))} />
          : '') },
      ]} />
    </Card>
  );
}

function Devices({ edit }: { edit: boolean }) {
  const { message } = App.useApp();
  const { data, reload, loading } = useGet<any[]>('/telematics/devices');
  const [editing, setEditing] = useState<any | null>(null);
  const [sim, setSim] = useState(false);
  const [form] = Form.useForm();
  const [simForm] = Form.useForm();
  const unlinked = (data ?? []).filter((d) => !d.asset_id).length;
  return (
    <Card size="small" title="Trackers" extra={edit && (
      <Space>
        <Button onClick={() => setSim(true)}>Add simulated trackers</Button>
        <Button icon={<PlusOutlined />} onClick={() => setEditing({ active: true })}>Add tracker</Button>
      </Space>
    )}>
      {unlinked > 0 && <Alert type="warning" showIcon style={{ marginBottom: 8 }} title={`${unlinked} tracker(s) are sending data but are not linked to an asset`} />}
      <Table size="small" rowKey="id" loading={loading} dataSource={data} pagination={{ pageSize: 20, hideOnSinglePage: true }} columns={[
        { title: 'Device ID', dataIndex: 'device_uid', render: (v) => <Typography.Text code>{v}</Typography.Text> },
        { title: 'Asset', render: (d: any) => (d.asset_id ? `${d.asset_no} · ${d.asset_name}` : <Tag color="orange">Not linked</Tag>) },
        { title: 'Source', render: (d: any) => d.source_name ?? 'Manual' },
        { title: 'Status', dataIndex: 'status', render: (s) => (s ? <Tag color={FLEET_STATUS[s]?.color}>{FLEET_STATUS[s]?.label}</Tag> : '-') },
        { title: 'Last seen', dataIndex: 'last_seen_at', render: (d) => (d ? dayjs(d).format('DD MMM HH:mm') : 'never') },
        { title: '', render: (d: any) => (d.active ? null : <Tag>Off</Tag>) },
        ...(edit ? [{ title: '', render: (d: any) => <Button size="small" onClick={() => setEditing(d)}>{d.asset_id ? 'Edit' : 'Link'}</Button> }] : []),
      ]} />
      <Modal open={!!editing} title={editing?.id ? `Tracker ${editing.device_uid}` : 'Add tracker'} onCancel={() => setEditing(null)} onOk={() => form.submit()} destroyOnHidden
        afterOpenChange={(o) => o && form.setFieldsValue(editing)}>
        <Form form={form} layout="vertical" onFinish={async (v) => {
          try {
            const body = { ...v, asset_id: v.asset_id ?? null };
            if (editing.id) await put(`/telematics/devices/${editing.id}`, body); else await post('/telematics/devices', body);
            message.success('Saved'); setEditing(null); reload();
          } catch (e) { message.error(errorText(e)); }
        }}>
          <Form.Item name="device_uid" label="Device ID (IMEI)" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="name" label="Name"><Input /></Form.Item>
          <Form.Item name="asset_id" label="Asset"><AssetPicker /></Form.Item>
          <Form.Item name="active" valuePropName="checked"><Checkbox>Active (data from inactive trackers is ignored)</Checkbox></Form.Item>
        </Form>
      </Modal>
      <Modal open={sim} title="Add simulated trackers" onCancel={() => setSim(false)} onOk={() => simForm.submit()} destroyOnHidden okText="Add">
        <Typography.Paragraph type="secondary">
          Each asset gets a tracker that drives round its location during working hours: vehicles on the road, equipment on site. Turn the simulator on in the settings above.
        </Typography.Paragraph>
        <Form form={simForm} layout="vertical" initialValues={{ backfill_days: 1 }} onFinish={async (v) => {
          try {
            const r = await post('/telematics/simulator/devices', v);
            message.success(`${r.added} tracker(s) added, ${r.positions} positions`); setSim(false); reload();
          } catch (e) { message.error(errorText(e)); }
        }}>
          <Form.Item name="asset_ids" label="Assets" rules={[{ required: true }]}><AssetPicker multiple /></Form.Item>
          <Form.Item name="backfill_days" label="Fill in history for the last" extra="Takes a few seconds per day"><InputNumber min={0} max={14} addonAfter="days" /></Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
