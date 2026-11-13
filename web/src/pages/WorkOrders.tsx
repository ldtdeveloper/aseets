import { useEffect, useState } from 'react';
import { App, Button, Card, Checkbox, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Table, Typography } from 'antd';
import { PlusOutlined, MinusCircleOutlined } from '@ant-design/icons';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, money, post, PRIORITY, WO_STATUS, WO_TYPE } from '../api';
import { PriorityTag, WoStatusTag } from '../components/StatusTag';
import { AssetPicker } from '../components/AssetPicker';

export function WorkOrdersPage() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const qs = new URLSearchParams(params);
  if (!qs.get('status') && !qs.has('all')) qs.set('status', 'unfinished');
  qs.delete('all');
  const { data, loading } = useGet<any>(`/work-orders?${qs}`);
  const users = useGet<any[]>(can.manageMaintenance(user?.role) ? '/users' : null).data;

  const set = (k: string, v?: string | null) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    if (k === 'status') { p.delete('all'); if (v === 'all') { p.delete('status'); p.set('all', '1'); } }
    p.delete('page');
    setParams(p);
  };
  const status = params.has('all') ? 'all' : params.get('status') ?? 'unfinished';

  return (
    <>
      <div className="page-head">
        <h2>Work orders</h2>
        {can.requestMaintenance(user?.role) && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
            {can.manageMaintenance(user?.role) ? 'New work order' : 'Request maintenance'}
          </Button>
        )}
      </div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Input.Search allowClear placeholder="Search WO number, title, asset" defaultValue={params.get('q') ?? ''} style={{ width: 280 }} onSearch={(v) => set('q', v)} />
          <Select style={{ width: 190 }} value={status} onChange={(v) => set('status', v)} options={[
            { value: 'unfinished', label: 'Not finished' }, { value: 'all', label: 'All statuses' }, { value: 'completed,closed', label: 'Completed or closed' },
            ...Object.entries(WO_STATUS).map(([value, s]) => ({ value, label: s.label }))]} />
          <Select allowClear placeholder="Type" style={{ width: 150 }} value={params.get('type') ?? undefined} onChange={(v) => set('type', v)}
            options={Object.entries(WO_TYPE).map(([value, label]) => ({ value, label }))} />
          <Select allowClear placeholder="Priority" style={{ width: 130 }} value={params.get('priority') ?? undefined} onChange={(v) => set('priority', v)}
            options={Object.entries(PRIORITY).map(([value, p]) => ({ value, label: p.label }))} />
          {can.doMaintenance(user?.role) && (
            <Select allowClear placeholder="Assigned to" style={{ width: 200 }} value={params.get('assigned_to') ?? undefined} onChange={(v) => set('assigned_to', v)}
              options={[{ value: 'me', label: 'Me' }, { value: 'none', label: 'Nobody yet' },
                ...(users ?? []).filter((u) => u.active && can.doMaintenance(u.role)).map((u) => ({ value: u.id, label: u.name }))]} />
          )}
          <Checkbox checked={params.get('overdue') === 'true'} onChange={(e) => set('overdue', e.target.checked ? 'true' : null)}>Overdue only</Checkbox>
        </Space>
      </Card>
      <Table rowKey="id" loading={loading} dataSource={data?.rows} size="middle"
        onRow={(r: any) => ({ onClick: () => nav(`/work-orders/${r.id}`), style: { cursor: 'pointer' } })}
        pagination={{
          current: data?.page, pageSize: data?.page_size, total: data?.total, showSizeChanger: true, showTotal: (t) => `${t} work orders`,
          onChange: (page, size) => { const p = new URLSearchParams(params); p.set('page', String(page)); p.set('page_size', String(size)); setParams(p); },
        }}
        columns={[
          { title: 'WO no.', dataIndex: 'wo_no', render: (v, r: any) => <Link to={`/work-orders/${r.id}`} onClick={(e) => e.stopPropagation()}>{v}</Link> },
          { title: 'Title', dataIndex: 'title', render: (v, r: any) => <>{v}<div><Typography.Text type="secondary" style={{ fontSize: 12 }}>{WO_TYPE[r.type]}{r.plan_name ? ' · from plan' : ''}</Typography.Text></div></> },
          { title: 'Asset', render: (r: any) => <Link to={`/assets/${r.asset_id}`} onClick={(e) => e.stopPropagation()}>{r.asset_no}</Link>, },
          { title: 'Asset name', dataIndex: 'asset_name', responsive: ['lg'] },
          { title: 'Priority', dataIndex: 'priority', render: (p) => <PriorityTag priority={p} /> },
          { title: 'Status', dataIndex: 'status', render: (s) => <WoStatusTag status={s} /> },
          { title: 'Due', dataIndex: 'due_date', render: (d, r: any) => (d ? <Typography.Text type={r.overdue ? 'danger' : undefined}>{dayjs(d).format('DD MMM YYYY')}</Typography.Text> : '') },
          { title: 'Assigned to', dataIndex: 'assigned_to_name' },
          { title: 'Cost', align: 'right', render: (r: any) => money(Number(r.labour_cost) + Number(r.parts_cost) + Number(r.external_cost)) },
        ]} />
      <WorkOrderModal open={creating} onClose={() => setCreating(false)} onDone={(w) => { setCreating(false); nav(`/work-orders/${w.id}`); }} />
    </>
  );
}

/**
 * New work order, or a maintenance request for users who cannot create work orders.
 * Pass `assetId` to raise it for one asset (from the asset page).
 */
export function WorkOrderModal({ open, onClose, onDone, assetId }: { open: boolean; onClose: () => void; onDone: (wo: any) => void; assetId?: string }) {
  const { user } = useAuth();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const manager = can.manageMaintenance(user?.role);
  const users = useGet<any[]>(open && manager ? '/users' : null).data;
  useEffect(() => { if (open) form.setFieldsValue({ asset_id: assetId, type: 'corrective', priority: 'medium', takes_asset_offline: true, checklist: [] }); }, [open, assetId, form]);
  return (
    <Modal open={open} title={manager ? 'New work order' : 'Request maintenance'} onCancel={onClose} onOk={() => form.submit()} confirmLoading={busy}
      okText={manager ? 'Create' : 'Send request'} destroyOnHidden width={640}>
      {!manager && <Typography.Paragraph type="secondary">A maintenance manager will review the request and assign it.</Typography.Paragraph>}
      <Form form={form} layout="vertical" onFinish={async (v) => {
        setBusy(true);
        try {
          const w = await post('/work-orders', {
            ...v, due_date: v.due_date?.format('YYYY-MM-DD'), assigned_to: v.assigned_to ?? null,
            checklist: (v.checklist ?? []).filter((i: any) => i?.label?.trim()).map((i: any) => ({ label: i.label.trim(), required: !!i.required })),
          });
          message.success(manager ? `${w.wo_no} created` : `Request ${w.wo_no} sent`);
          onDone(w);
        } catch (e) { message.error(errorText(e)); } finally { setBusy(false); }
      }}>
        <Form.Item name="asset_id" label="Asset" rules={[{ required: true }]} hidden={!!assetId}><AssetPicker /></Form.Item>
        <Form.Item name="title" label={manager ? 'Title' : 'What is wrong?'} rules={[{ required: true }]}><Input maxLength={200} /></Form.Item>
        <Form.Item name="description" label="Details"><Input.TextArea rows={3} /></Form.Item>
        <Space wrap>
          <Form.Item name="type" label="Type"><Select style={{ width: 160 }} options={Object.entries(WO_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Form.Item name="priority" label="Priority"><Select style={{ width: 130 }} options={Object.entries(PRIORITY).map(([value, p]) => ({ value, label: p.label }))} /></Form.Item>
          <Form.Item name="due_date" label="Needed by"><DatePicker format="DD MMM YYYY" /></Form.Item>
        </Space>
        {manager && <>
          <Space wrap>
            <Form.Item name="assigned_to" label="Assign to"><Select allowClear showSearch={{ optionFilterProp: 'label' }} style={{ width: 240 }}
              options={users?.filter((u) => u.active && can.doMaintenance(u.role)).map((u) => ({ value: u.id, label: u.name }))} /></Form.Item>
            <Form.Item name="vendor" label="Outside vendor"><Input style={{ width: 220 }} /></Form.Item>
            <Form.Item name="external_cost" label="Vendor cost (INR)"><InputNumber min={0} style={{ width: 150 }} /></Form.Item>
          </Space>
          <ChecklistEditor />
        </>}
        <Form.Item name="takes_asset_offline" valuePropName="checked"><Checkbox>Asset is out of service while the work is done</Checkbox></Form.Item>
      </Form>
    </Modal>
  );
}

/** Checklist items under the form's `checklist` key: [{ label, required }]. */
export function ChecklistEditor() {
  return (
    <Form.Item label="Checklist">
      <Form.List name="checklist">
        {(fields, { add, remove }) => (
          <>
            {fields.map((f) => (
              <Space key={f.key} align="baseline" style={{ display: 'flex' }}>
                <Form.Item name={[f.name, 'label']} style={{ marginBottom: 8 }}><Input placeholder="Step" style={{ width: 360 }} /></Form.Item>
                <Form.Item name={[f.name, 'required']} valuePropName="checked" style={{ marginBottom: 8 }}><Checkbox>Required</Checkbox></Form.Item>
                <MinusCircleOutlined onClick={() => remove(f.name)} />
              </Space>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => add({ label: '', required: false })}>Add step</Button>
          </>
        )}
      </Form.List>
    </Form.Item>
  );
}
