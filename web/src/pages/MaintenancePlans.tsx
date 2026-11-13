import { useEffect, useState } from 'react';
import { App, Button, Card, Checkbox, Col, DatePicker, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Typography } from 'antd';
import { PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, get, post, put, PRIORITY, UNIT_LABEL } from '../api';
import { DueTag, PriorityTag } from '../components/StatusTag';
import { AssetPicker } from '../components/AssetPicker';
import { ChecklistEditor } from './WorkOrders';

const num = (v: unknown) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-IN'));
const meterLabel = (key?: string | null) => key?.replace(/_/g, ' ') ?? '';

/** "Every 6 months or 10,000 odometer, whichever first" */
export function scheduleText(p: any) {
  const time = p.interval_value ? `every ${p.interval_value} ${p.interval_value === 1 ? p.interval_unit : UNIT_LABEL[p.interval_unit]}` : '';
  const meter = p.meter_key ? `every ${num(p.meter_interval)} ${meterLabel(p.meter_key)}` : '';
  return [time, meter].filter(Boolean).join(' or ') + (time && meter ? ', whichever first' : '');
}

export function nextDueText(p: any) {
  return [p.next_due_date && dayjs(p.next_due_date).format('DD MMM YYYY'),
    p.next_due_meter && `at ${num(p.next_due_meter)}${p.current_meter !== null && p.current_meter !== undefined ? ` (now ${num(p.current_meter)})` : ''}`]
    .filter(Boolean).join(' · ');
}

export function MaintenancePlansPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const qs = new URLSearchParams();
  for (const k of ['q', 'due_state', 'active']) if (params.get(k)) qs.set(k, params.get(k)!);
  const { data, loading, reload } = useGet<any[]>(`/maintenance-plans?${qs}`);
  const manage = can.manageMaintenance(user?.role);
  const highlight = params.get('highlight');
  const set = (k: string, v?: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); p.delete('highlight'); setParams(p); };

  return (
    <>
      <div className="page-head">
        <h2>Maintenance plans</h2>
        {manage && (
          <Space wrap>
            <Button icon={<ThunderboltOutlined />} loading={busy} onClick={async () => {
              setBusy(true);
              try {
                const r = await post('/maintenance-plans/generate');
                message.success(r.created ? `${r.created} work order(s) created: ${r.work_orders.map((w: any) => w.wo_no).join(', ')}` : 'Nothing is due; no work orders created');
                reload();
              } catch (e) { message.error(errorText(e)); } finally { setBusy(false); }
            }}>Create due work orders now</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({})}>New plan</Button>
          </Space>
        )}
      </div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Input.Search allowClear placeholder="Search plan or asset" defaultValue={params.get('q') ?? ''} style={{ width: 260 }} onSearch={(v) => set('q', v)} />
          <Select allowClear placeholder="State" style={{ width: 170 }} value={params.get('due_state') ?? undefined} onChange={(v) => set('due_state', v)}
            options={[{ value: 'overdue', label: 'Overdue' }, { value: 'overdue,due', label: 'Due or overdue' }, { value: 'due', label: 'Due' }, { value: 'scheduled', label: 'Scheduled' }, { value: 'inactive', label: 'Inactive' }]} />
          <Checkbox checked={params.get('active') === 'all'} onChange={(e) => set('active', e.target.checked ? 'all' : null)}>Include inactive</Checkbox>
        </Space>
        <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
          Work orders are created automatically every hour for plans that are due (within their lead time or meter lead).
        </Typography.Paragraph>
      </Card>
      <Table rowKey="id" loading={loading} dataSource={data} size="middle" pagination={{ pageSize: 50, hideOnSinglePage: true }}
        rowClassName={(r: any) => (r.id === highlight ? 'ant-table-row-selected' : '')}
        columns={[
          { title: 'Asset', render: (r: any) => <><Link to={`/assets/${r.asset_id}`}>{r.asset_no}</Link><div className="muted" style={{ fontSize: 12 }}>{r.asset_name}</div></> },
          { title: 'Plan', render: (r: any) => <>{r.name}<div className="muted" style={{ fontSize: 12 }}>{scheduleText(r)}</div></> },
          { title: 'Priority', dataIndex: 'priority', render: (p) => <PriorityTag priority={p} />, responsive: ['lg'] },
          { title: 'Last done', render: (r: any) => [r.last_done_date && dayjs(r.last_done_date).format('DD MMM YYYY'), r.last_done_meter && `at ${num(r.last_done_meter)}`].filter(Boolean).join(' · ') || '-' },
          { title: 'Next due', render: (r: any) => nextDueText(r) },
          { title: 'State', dataIndex: 'due_state', render: (s) => <DueTag state={s} /> },
          { title: 'Work order', render: (r: any) => (r.open_work_order_id ? <Link to={`/work-orders/${r.open_work_order_id}`}>{r.open_work_order_no}</Link> : '') },
          { title: 'Assigned to', dataIndex: 'assigned_to_name', responsive: ['xl'] },
          ...(manage ? [{ title: '', render: (r: any) => <Button size="small" onClick={() => setEditing(r)}>Edit</Button> }] : []),
        ]} />
      <PlanModal plan={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} />
    </>
  );
}

/**
 * Create a plan (for one or several assets) or edit one. `plan` is null when closed,
 * {} or { asset_ids: [...] } to create, or a stored plan to edit.
 */
export function PlanModal({ plan, onClose, onDone }: { plan: any | null; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [meters, setMeters] = useState<any[]>([]);
  const users = useGet<any[]>(plan ? '/users' : null).data;
  const editing = !!plan?.id;
  const assetIds: string[] | undefined = Form.useWatch('asset_ids', form);
  const firstAsset = editing ? plan.asset_id : assetIds?.[0];
  const meterKey = Form.useWatch('meter_key', form);

  // meters offered are the number fields of the (first) chosen asset's category
  useEffect(() => {
    if (!firstAsset) { setMeters([]); return; }
    get(`/assets/${firstAsset}/maintenance`).then((m) => setMeters(m.meter_fields)).catch(() => setMeters([]));
  }, [firstAsset]);
  const meter = meters.find((f) => f.key === meterKey);

  return (
    <Modal open={!!plan} title={editing ? `Edit plan: ${plan.name}` : 'New maintenance plan'} onCancel={onClose} onOk={() => form.submit()} destroyOnHidden width={760}
      afterOpenChange={(o) => {
        if (!o) return;
        form.resetFields();
        if (editing) {
          form.setFieldsValue({
            ...plan, interval_value: plan.interval_value ?? undefined, meter_interval: plan.meter_interval ? Number(plan.meter_interval) : undefined,
            last_done_date: plan.last_done_date ? dayjs(plan.last_done_date) : null, next_due_date: plan.next_due_date ? dayjs(plan.next_due_date) : null,
            last_done_meter: plan.last_done_meter !== null ? Number(plan.last_done_meter) : undefined,
            next_due_meter: plan.next_due_meter !== null ? Number(plan.next_due_meter) : undefined,
            meter_lead: Number(plan.meter_lead), estimated_hours: plan.estimated_hours ? Number(plan.estimated_hours) : undefined,
            estimated_cost: plan.estimated_cost ? Number(plan.estimated_cost) : undefined,
          });
        } else {
          form.setFieldsValue({ asset_ids: plan.asset_ids ?? [], wo_type: 'preventive', priority: 'medium', lead_days: 7, meter_lead: 0, takes_asset_offline: true, checklist: [] });
        }
      }}>
      <Form form={form} layout="vertical" onFinish={async (v) => {
        const d = (x: any) => (x ? x.format('YYYY-MM-DD') : null);
        const body: any = {
          ...v, last_done_date: d(v.last_done_date), next_due_date: d(v.next_due_date),
          interval_value: v.interval_value ?? null, interval_unit: v.interval_value ? v.interval_unit ?? null : null,
          meter_key: v.meter_key ?? null, meter_interval: v.meter_key ? v.meter_interval ?? null : null,
          last_done_meter: v.last_done_meter ?? null, next_due_meter: v.meter_key ? v.next_due_meter ?? null : null,
          assigned_to: v.assigned_to ?? null, vendor: v.vendor || null, description: v.description || null,
          estimated_hours: v.estimated_hours ?? null, estimated_cost: v.estimated_cost ?? null,
          checklist: (v.checklist ?? []).filter((i: any) => i?.label?.trim()).map((i: any) => ({ label: i.label.trim(), required: !!i.required })),
        };
        // when editing, a blank "next due" means "work it out from the schedule"
        if (editing) {
          delete body.asset_ids;
          if (!body.next_due_date || !form.isFieldTouched('next_due_date')) delete body.next_due_date;
          if (body.next_due_meter === null || !form.isFieldTouched('next_due_meter')) delete body.next_due_meter;
        }
        try {
          if (editing) await put(`/maintenance-plans/${plan.id}`, body);
          else { const r = await post('/maintenance-plans', body); message.success(`${r.length} plan(s) created`); }
          if (editing) message.success('Saved');
          onDone();
        } catch (e) { message.error(errorText(e)); }
      }}>
        {!editing && (
          <Form.Item name="asset_ids" label="Assets" rules={[{ required: true, message: 'Choose at least one asset' }]}
            extra="Choose several to give each of them the same plan (e.g. all DG sets). A meter must exist on every one.">
            <AssetPicker multiple />
          </Form.Item>
        )}
        <Row gutter={16}>
          <Col xs={24} md={12}><Form.Item name="name" label="Plan name" rules={[{ required: true }]}><Input placeholder="e.g. 250-hour service" /></Form.Item></Col>
          <Col xs={12} md={6}><Form.Item name="wo_type" label="Type"><Select options={[{ value: 'preventive', label: 'Preventive' }, { value: 'inspection', label: 'Inspection' }, { value: 'calibration', label: 'Calibration' }]} /></Form.Item></Col>
          <Col xs={12} md={6}><Form.Item name="priority" label="Priority"><Select options={Object.entries(PRIORITY).map(([value, p]) => ({ value, label: p.label }))} /></Form.Item></Col>
        </Row>
        <Form.Item name="description" label="Instructions"><Input.TextArea rows={2} /></Form.Item>

        <Card size="small" title="Schedule: by time, by meter, or both (whichever comes first)" style={{ marginBottom: 16 }}>
          <Row gutter={16}>
            <Col xs={24} md={12}>
              <Form.Item label="Every">
                <Space.Compact>
                  <Form.Item name="interval_value" noStyle><InputNumber min={1} placeholder="3" style={{ width: 90 }} /></Form.Item>
                  <Form.Item name="interval_unit" noStyle><Select allowClear placeholder="months" style={{ width: 120 }} options={Object.entries(UNIT_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item>
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item label={`Or every${meter?.unit ? ` (${meter.unit})` : ''}`} extra={!firstAsset ? 'Choose an asset to see its meters' : meters.length === 0 ? 'This asset has no meter fields' : undefined}>
                <Space.Compact>
                  <Form.Item name="meter_interval" noStyle><InputNumber min={1} placeholder="10000" style={{ width: 110 }} /></Form.Item>
                  <Form.Item name="meter_key" noStyle><Select allowClear placeholder="meter" style={{ width: 180 }} options={meters.map((f) => ({ value: f.key, label: f.label }))} /></Form.Item>
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col xs={12} md={6}><Form.Item name="last_done_date" label="Last done on"><DatePicker format="DD MMM YYYY" /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="next_due_date" label="Next due on" extra="Blank: from the schedule"><DatePicker format="DD MMM YYYY" /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="last_done_meter" label="Last done at meter"
              extra={meter?.current !== undefined && meter?.current !== null ? `Now ${num(meter.current)}` : undefined}><InputNumber min={0} style={{ width: '100%' }} disabled={!meterKey} /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="next_due_meter" label="Next due at meter" extra="Blank: from the schedule"><InputNumber min={0} style={{ width: '100%' }} disabled={!meterKey} /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="lead_days" label="Create work order (days before)"><InputNumber min={0} max={365} style={{ width: '100%' }} /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="meter_lead" label="… or meter units before"><InputNumber min={0} style={{ width: '100%' }} disabled={!meterKey} /></Form.Item></Col>
          </Row>
        </Card>

        <Row gutter={16}>
          <Col xs={24} md={8}><Form.Item name="assigned_to" label="Assign work orders to"><Select allowClear showSearch={{ optionFilterProp: 'label' }}
            options={users?.filter((u) => u.active && can.doMaintenance(u.role)).map((u) => ({ value: u.id, label: u.name }))} /></Form.Item></Col>
          <Col xs={24} md={8}><Form.Item name="vendor" label="Service vendor"><Input /></Form.Item></Col>
          <Col xs={12} md={4}><Form.Item name="estimated_hours" label="Est. hours"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
          <Col xs={12} md={4}><Form.Item name="estimated_cost" label="Est. cost"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
        </Row>
        <ChecklistEditor />
        <Space wrap>
          <Form.Item name="takes_asset_offline" valuePropName="checked"><Checkbox>Asset is out of service during the work</Checkbox></Form.Item>
          {editing && <Form.Item name="active" valuePropName="checked"><Checkbox>Active</Checkbox></Form.Item>}
        </Space>
      </Form>
    </Modal>
  );
}
