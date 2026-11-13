import { useEffect, useState } from 'react';
import {
  App, Button, Card, Col, DatePicker, Descriptions, Dropdown, Empty, Form, Input, InputNumber, Modal, Row, Select, Space,
  Table, Tabs, Tag, Timeline, TreeSelect, Typography, Upload,
} from 'antd';
import { EditOutlined, PrinterOutlined, UploadOutlined, DownOutlined } from '@ant-design/icons';
import { Link, useNavigate, useParams } from 'react-router-dom';
import dayjs from 'dayjs';
import QRCode from 'qrcode';
import { useAuth } from '../auth';
import { useGet, locationTree } from '../hooks';
import { api, can, errorText, getToken, money, post, type FieldSpec } from '../api';
import { StatusTag } from '../components/StatusTag';
import { showValue } from '../components/DynamicFields';
import { EVENT_LABEL } from './Dashboard';
import { AssetMaintenance } from './AssetMaintenance';
import { AssetDepreciation } from './AssetDepreciation';

type Action = 'assign' | 'return' | 'transfer' | 'maintenance' | 'maintenance_done' | 'lost' | 'found' | 'dispose' | null;

export function AssetDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const nav = useNavigate();
  const { data: a, reload } = useGet<any>(`/assets/${id}`);
  const [action, setAction] = useState<Action>(null);
  const [qr, setQr] = useState('');
  useEffect(() => { if (a) QRCode.toDataURL(a.qr_code, { margin: 1, width: 240 }).then(setQr); }, [a]);
  if (!a) return null;

  const role = user?.role;
  const live = a.status !== 'disposed';
  const actions = [
    can.writeAssets(role) && a.status === 'available' && { key: 'assign', label: 'Assign' },
    can.writeAssets(role) && a.status === 'in_use' && { key: 'return', label: 'Return' },
    can.writeAssets(role) && live && a.status !== 'lost' && { key: 'transfer', label: 'Transfer' },
    can.setMaintenance(role) && ['available', 'in_use'].includes(a.status) && { key: 'maintenance', label: 'Send for maintenance' },
    can.setMaintenance(role) && a.status === 'under_maintenance' && { key: 'maintenance_done', label: 'Back from maintenance' },
    can.setMaintenance(role) && ['available', 'in_use'].includes(a.status) && { key: 'lost', label: 'Mark lost' },
    can.setMaintenance(role) && a.status === 'lost' && { key: 'found', label: 'Mark found' },
    can.dispose(role) && live && { key: 'dispose', label: 'Dispose', danger: true },
  ].filter(Boolean) as any[];

  const fields: FieldSpec[] = a.template.fields;
  const groups = new Map<string, FieldSpec[]>();
  for (const f of fields) groups.set(f.group ?? 'Details', [...(groups.get(f.group ?? 'Details') ?? []), f]);
  const unknownKeys = Object.keys(a.attributes).filter((k) => !fields.some((f) => f.key === k));

  return (
    <>
      <div className="page-head">
        <div>
          <Typography.Text type="secondary">{a.category_name}</Typography.Text>
          <h2>{a.asset_no} · {a.name} <StatusTag status={a.status} /></h2>
        </div>
        <Space wrap>
          <Button icon={<PrinterOutlined />} onClick={() => window.open(`/labels?ids=${a.id}`, '_blank')}>Print label</Button>
          {can.viewFleet(role) && a.tracking_mode === 'gps' && <Button onClick={() => nav(`/fleet/history/${a.id}`)}>GPS history</Button>}
          {can.writeAssets(role) && live && <Button icon={<EditOutlined />} onClick={() => nav(`/assets/${a.id}/edit`)}>Edit</Button>}
          {actions.length > 0 && (
            <Dropdown menu={{ items: actions, onClick: (e) => setAction(e.key as Action) }}>
              <Button type="primary">Actions <DownOutlined /></Button>
            </Dropdown>
          )}
        </Space>
      </div>

      <Row gutter={16}>
        <Col xs={24} xl={17}>
          <Tabs items={[
            {
              key: 'details', label: 'Details', children: (
                <>
                  <Card size="small" style={{ marginBottom: 16 }}>
                    <Descriptions size="small" column={{ xs: 1, md: 2, lg: 3 }} items={[
                      { label: 'Location', children: a.location_name ?? '-' },
                      { label: 'Department', children: a.department_name ?? '-' },
                      { label: 'Custodian', children: a.custodian_name ?? '-' },
                      { label: 'Acquired', children: a.acquisition_date ? dayjs(a.acquisition_date).format('DD MMM YYYY') : '-' },
                      { label: 'Cost', children: money(a.cost, a.currency) || '-' },
                      { label: 'Vendor', children: a.vendor ?? '-' },
                      { label: 'PO / invoice', children: [a.po_number, a.invoice_number].filter(Boolean).join(' / ') || '-' },
                      { label: 'Warranty until', children: a.warranty_expiry ? showValue({ key: 'w', label: 'w', type: 'date', expiry: true }, a.warranty_expiry) : '-' },
                      { label: 'Depreciation', children: a.depreciation_method === 'none' ? 'Not depreciated' : `${a.depreciation_method.replace(/_/g, ' ')}, ${a.useful_life_months ? `${a.useful_life_months / 12} yrs` : ''}` },
                      ...(a.parent_asset_id ? [{ label: 'Part of', children: <Link to={`/assets/${a.parent_asset_id}`}>{a.parent_asset_no} · {a.parent_asset_name}</Link> }] : []),
                      ...(a.status === 'disposed' ? [{ label: 'Disposed', children: `${dayjs(a.disposed_at).format('DD MMM YYYY')}, ${a.disposal_method?.replace(/_/g, ' ')}${a.disposal_value ? `, ${money(a.disposal_value)}` : ''}${a.disposal_gain_loss !== null && a.disposal_gain_loss !== undefined ? ` (${Number(a.disposal_gain_loss) >= 0 ? 'gain' : 'loss'} ${money(Math.abs(Number(a.disposal_gain_loss)))})` : ''}` }] : []),
                    ]} />
                  </Card>
                  {[...groups.entries()].map(([g, fs]) => (
                    <Card key={g} size="small" title={g} style={{ marginBottom: 16 }}>
                      <Descriptions size="small" column={{ xs: 1, md: 2, lg: 3 }}
                        items={fs.map((f) => ({ key: f.key, label: f.label, children: showValue(f, a.attributes[f.key]) }))} />
                    </Card>
                  ))}
                  {unknownKeys.length > 0 && (
                    <Card size="small" title="Fields no longer in the template" style={{ marginBottom: 16 }}>
                      <Descriptions size="small" items={unknownKeys.map((k) => ({ key: k, label: k, children: JSON.stringify(a.attributes[k]) }))} />
                    </Card>
                  )}
                </>
              ),
            },
            {
              key: 'history', label: `History (${a.events.length})`, children: (
                <Card size="small">
                  <Timeline items={a.events.map((e: any) => ({
                    key: e.id,
                    color: e.event_type === 'disposed' ? 'red' : e.event_type.startsWith('maintenance') || e.event_type.startsWith('work_order') ? 'orange' : 'blue',
                    content: (
                      <div>
                        <b>{EVENT_LABEL[e.event_type] ?? e.event_type}</b>{' '}
                        <Typography.Text type="secondary">{dayjs(e.at).format('DD MMM YYYY HH:mm')} · {e.actor_name ?? 'system'}</Typography.Text>
                        <EventData e={e} />
                      </div>
                    ),
                  }))} />
                </Card>
              ),
            },
            {
              key: 'assignments', label: `Assignments (${a.assignments.length})`, children: (
                <Table size="small" rowKey="id" dataSource={a.assignments} pagination={false} columns={[
                  { title: 'Assigned to', render: (r: any) => r.assignee_name ?? r.department_name },
                  { title: 'Department', dataIndex: 'department_name' },
                  { title: 'From', dataIndex: 'assigned_at', render: (d) => dayjs(d).format('DD MMM YYYY') },
                  { title: 'Returned', dataIndex: 'returned_at', render: (d) => (d ? dayjs(d).format('DD MMM YYYY') : <Tag color="blue">Current</Tag>) },
                  { title: 'Condition out / in', render: (r: any) => [r.condition_out, r.condition_in].filter(Boolean).join(' / ') },
                  { title: 'By', dataIndex: 'assigned_by_name' },
                ]} />
              ),
            },
            { key: 'docs', label: `Documents (${a.documents.length})`, children: <Documents asset={a} onChange={reload} /> },
            { key: 'maintenance', label: 'Maintenance', children: <AssetMaintenance asset={a} onChange={reload} /> },
            ...(can.viewFinance(role) ? [{ key: 'depreciation', label: 'Depreciation', children: <AssetDepreciation asset={a} onChange={reload} /> }] : []),
            ...(a.components.length ? [{
              key: 'components', label: `Components (${a.components.length})`, children: (
                <Table size="small" rowKey="id" dataSource={a.components} pagination={false} columns={[
                  { title: 'Asset no.', dataIndex: 'asset_no', render: (v, r: any) => <Link to={`/assets/${r.id}`}>{v}</Link> },
                  { title: 'Name', dataIndex: 'name' },
                  { title: 'Status', dataIndex: 'status', render: (s) => <StatusTag status={s} /> },
                ]} />
              ),
            }] : []),
          ]} />
        </Col>
        <Col xs={24} xl={7}>
          <Card size="small" title="Tag" style={{ marginTop: 56 }}>
            <div style={{ textAlign: 'center' }}>
              {qr && <img src={qr} alt={`QR code ${a.qr_code}`} style={{ width: 180 }} />}
              <div style={{ fontWeight: 700 }}>{a.qr_code}</div>
            </div>
            <Descriptions size="small" column={1} style={{ marginTop: 12 }} items={[
              { label: 'RFID EPC', children: <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{a.rfid_epc ?? '-'}</span> },
              { label: 'Registered', children: `${dayjs(a.created_at).format('DD MMM YYYY')} by ${a.created_by_name ?? 'system'}` },
              { label: 'Template', children: `v${a.template_version}` },
            ]} />
          </Card>
        </Col>
      </Row>
      <ActionModal action={action} asset={a} onClose={() => setAction(null)} onDone={() => { setAction(null); reload(); }} />
    </>
  );
}

function EventData({ e }: { e: any }) {
  const d = e.data ?? {};
  if (e.event_type === 'updated' && d.changes) {
    return <div style={{ fontSize: 12 }}>{Object.entries(d.changes).map(([k, v]: any) => (
      <div key={k}><Typography.Text type="secondary">{k.replace('attributes.', '')}:</Typography.Text> {fmt(v.from)} → {fmt(v.to)}</div>
    ))}</div>;
  }
  const bits = Object.entries(d).filter(([k, v]) => v !== null && v !== undefined && !k.endsWith('_id') && typeof v !== 'object');
  return bits.length ? <div style={{ fontSize: 12 }} className="muted">{bits.map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ')}</div> : null;
}
const fmt = (v: unknown) => (v === undefined || v === null || v === '' ? '(empty)' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function ActionModal({ action, asset, onClose, onDone }: { action: Action; asset: any; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const users = useGet<any[]>(action === 'assign' ? '/users' : null).data;
  const depts = useGet<any[]>(action === 'assign' || action === 'transfer' ? '/departments' : null).data;
  const locs = useGet<any[]>(action ? '/locations' : null).data;
  useEffect(() => { form.resetFields(); }, [action, form]);
  const disposeOn = Form.useWatch('date', form);
  const proceeds = Form.useWatch('value', form);
  const { user } = useAuth();
  const preview = useGet<any>(action === 'dispose' && disposeOn && can.viewFinance(user?.role)
    ? `/assets/${asset.id}/depreciation?dispose_on=${disposeOn.format('YYYY-MM-DD')}&value=${Number(proceeds ?? 0)}` : null).data?.preview;
  if (!action) return null;

  const titles: Record<string, string> = {
    assign: 'Assign asset', return: 'Return asset', transfer: 'Transfer asset', maintenance: 'Send for maintenance',
    maintenance_done: 'Back from maintenance', lost: 'Mark as lost', found: 'Mark as found', dispose: 'Dispose asset',
  };
  const submit = async (v: any) => {
    setBusy(true);
    try {
      const id = asset.id;
      if (action === 'assign') await post(`/assets/${id}/assign`, { ...v, expected_return: v.expected_return?.format('YYYY-MM-DD') });
      if (action === 'return') await post(`/assets/${id}/return`, v);
      if (action === 'transfer') await post(`/assets/${id}/transfer`, v);
      if (action === 'maintenance') await post(`/assets/${id}/status`, { status: 'under_maintenance', notes: v.notes });
      if (action === 'maintenance_done') await post(`/assets/${id}/status`, { status: asset.custodian_id ? 'in_use' : 'available', notes: v.notes });
      if (action === 'lost') await post(`/assets/${id}/status`, { status: 'lost', notes: v.notes });
      if (action === 'found') await post(`/assets/${id}/status`, { status: 'available', notes: v.notes });
      if (action === 'dispose') await post(`/assets/${id}/dispose`, { ...v, date: v.date.format('YYYY-MM-DD') });
      message.success('Done');
      onDone();
    } catch (e) { message.error(errorText(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open title={titles[action]} onCancel={onClose} onOk={() => form.submit()} confirmLoading={busy}
      okText={action === 'dispose' ? 'Dispose' : 'Save'} okButtonProps={{ danger: action === 'dispose' }}>
      <Form form={form} layout="vertical" onFinish={submit} initialValues={action === 'dispose' ? { date: dayjs() } : {}}>
        {action === 'assign' && <>
          <Form.Item name="user_id" label="Person"><Select allowClear showSearch optionFilterProp="label"
            options={users?.filter((u) => u.active).map((u) => ({ value: u.id, label: `${u.name}${u.employee_code ? ` (${u.employee_code})` : ''}${u.department_name ? ` · ${u.department_name}` : ''}` }))} /></Form.Item>
          <Form.Item name="department_id" label="Department" extra="Leave blank to use the person's department"><Select allowClear options={depts?.map((d) => ({ value: d.id, label: d.name }))} /></Form.Item>
          <Form.Item name="location_id" label="Location (if it moves)"><TreeSelect allowClear treeData={locationTree(locs)} treeDefaultExpandAll /></Form.Item>
          <Form.Item name="expected_return" label="Expected return"><DatePicker format="DD MMM YYYY" /></Form.Item>
          <Form.Item name="condition" label="Condition at handover"><Select allowClear options={['New', 'Good', 'Fair', 'Poor'].map((x) => ({ value: x, label: x }))} /></Form.Item>
        </>}
        {action === 'return' && <>
          <Form.Item name="condition" label="Condition on return"><Select allowClear options={['Good', 'Fair', 'Poor', 'Damaged'].map((x) => ({ value: x, label: x }))} /></Form.Item>
          <Form.Item name="location_id" label="Returned to location"><TreeSelect allowClear treeData={locationTree(locs)} treeDefaultExpandAll /></Form.Item>
        </>}
        {action === 'transfer' && <>
          <Form.Item name="location_id" label="New location"><TreeSelect allowClear treeData={locationTree(locs)} treeDefaultExpandAll /></Form.Item>
          <Form.Item name="department_id" label="New department"><Select allowClear options={depts?.map((d) => ({ value: d.id, label: d.name }))} /></Form.Item>
          <Form.Item name="reason" label="Reason" rules={[{ required: true }]}><Input /></Form.Item>
        </>}
        {action === 'dispose' && <>
          <Form.Item name="method" label="Method" rules={[{ required: true }]}><Select options={[
            { value: 'sold', label: 'Sold' }, { value: 'scrapped', label: 'Scrapped' }, { value: 'donated', label: 'Donated' },
            { value: 'written_off', label: 'Written off' }, { value: 'returned_to_vendor', label: 'Returned to vendor' }]} /></Form.Item>
          <Form.Item name="date" label="Disposal date" rules={[{ required: true }]}><DatePicker format="DD MMM YYYY" /></Form.Item>
          <Form.Item name="value" label="Sale / scrap value (INR)"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="buyer" label="Buyer"><Input /></Form.Item>
          {preview && (
            <Descriptions size="small" column={1} bordered style={{ marginBottom: 12 }} items={[
              { label: 'Book value on that date', children: money(preview.book) || '₹0' },
              { label: preview.gain_loss >= 0 ? 'Gain on disposal' : 'Loss on disposal', children: <b style={{ color: preview.gain_loss < 0 ? '#B8324B' : '#0B6E70' }}>{money(Math.abs(preview.gain_loss)) || '₹0'}</b> },
            ]} />
          )}
          <Typography.Paragraph type="warning">A disposed asset becomes read-only. Depreciation stops the day before the disposal date; the gain or loss goes into that month's depreciation journal.</Typography.Paragraph>
        </>}
        {action !== 'assign' && action !== 'transfer' && <Form.Item name="notes" label="Notes"><Input.TextArea rows={2} /></Form.Item>}
        {action === 'assign' && <Form.Item name="notes" label="Notes"><Input.TextArea rows={2} /></Form.Item>}
      </Form>
    </Modal>
  );
}

const DOC_TYPES = ['invoice', 'warranty', 'insurance', 'registration', 'permit', 'title_deed', 'lease', 'certificate', 'calibration', 'license', 'manual', 'photo', 'other'];

function Documents({ asset, onChange }: { asset: any; onChange: () => void }) {
  const { user } = useAuth();
  const { message } = App.useApp();
  const [type, setType] = useState('invoice');
  const [expiry, setExpiry] = useState<dayjs.Dayjs | null>(null);
  return (
    <Card size="small">
      {can.uploadDocs(user?.role) && asset.status !== 'disposed' && (
        <Space wrap style={{ marginBottom: 12 }}>
          <Select value={type} onChange={setType} style={{ width: 160 }} options={DOC_TYPES.map((t) => ({ value: t, label: t.replace('_', ' ') }))} />
          <DatePicker placeholder="Expiry (optional)" value={expiry} onChange={setExpiry} format="DD MMM YYYY" />
          <Upload showUploadList={false} customRequest={async ({ file }) => {
            const fd = new FormData();
            fd.append('file', file as Blob);
            fd.append('doc_type', type);
            if (expiry) fd.append('expiry_date', expiry.format('YYYY-MM-DD'));
            try { await api('POST', `/assets/${asset.id}/documents`, fd); message.success('Uploaded'); setExpiry(null); onChange(); } catch (e) { message.error(errorText(e)); }
          }}><Button icon={<UploadOutlined />}>Upload</Button></Upload>
        </Space>
      )}
      {asset.documents.length === 0 ? <Empty description="No documents" /> : (
        <Table size="small" rowKey="id" dataSource={asset.documents} pagination={false} columns={[
          { title: 'File', dataIndex: 'file_name', render: (v, r: any) => <a href={`/api/documents/${r.id}/download?token=${getToken()}`}>{v}</a> },
          { title: 'Type', dataIndex: 'doc_type', render: (v) => v.replace('_', ' ') },
          { title: 'Expiry', dataIndex: 'expiry_date', render: (v) => (v ? showValue({ key: 'e', label: 'e', type: 'date', expiry: true }, v) : '-') },
          { title: 'Uploaded', render: (r: any) => `${dayjs(r.uploaded_at).format('DD MMM YYYY')} · ${r.uploaded_by_name ?? ''}` },
        ]} />
      )}
    </Card>
  );
}
