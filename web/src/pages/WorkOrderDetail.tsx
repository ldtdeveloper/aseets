import { useEffect, useState } from 'react';
import {
  App, Button, Card, Checkbox, Col, DatePicker, Descriptions, Empty, Form, Input, InputNumber, Modal, Row, Select, Space, Table,
  Timeline, Typography,
} from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { Link, useParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, del, errorText, money, post, put, PRIORITY, UNFINISHED, WO_STATUS, WO_TYPE } from '../api';
import { PriorityTag, StatusTag, WoStatusTag } from '../components/StatusTag';
import { ChecklistEditor } from './WorkOrders';

type Act = 'accept' | 'start' | 'hold' | 'resume' | 'complete' | 'close' | 'reopen' | 'cancel';

const EVENT_TEXT: Record<string, string> = {
  created: 'Created', requested: 'Requested', accepted: 'Accepted', assigned: 'Assigned', updated: 'Edited', start: 'Work started',
  hold: 'Put on hold', resume: 'Resumed', complete: 'Completed', close: 'Closed', reopen: 'Reopened', cancel: 'Cancelled',
  labour_added: 'Labour logged', labour_removed: 'Labour removed', part_added: 'Part added', part_removed: 'Part removed', comment: 'Comment',
};

export function WorkOrderDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { data: w, reload } = useGet<any>(`/work-orders/${id}`);
  const [act, setAct] = useState<Act | null>(null);
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState('');
  if (!w) return null;

  const role = user?.role;
  const manage = can.manageMaintenance(role);
  // technicians work on their own orders, or pick up unassigned ones
  const mayWork = can.doMaintenance(role) && (role !== 'technician' || !w.assigned_to || w.assigned_to === user?.id);
  const recording = mayWork && ['open', 'in_progress', 'on_hold', 'completed'].includes(w.status);
  const editableLines = recording && w.status !== 'completed';

  const buttons: { key: Act; label: string; primary?: boolean; danger?: boolean }[] = ([
    manage && w.status === 'requested' && { key: 'accept', label: 'Accept', primary: true },
    mayWork && w.status === 'open' && { key: 'start', label: 'Start work', primary: true },
    mayWork && w.status === 'in_progress' && { key: 'hold', label: 'Put on hold' },
    mayWork && w.status === 'on_hold' && { key: 'resume', label: 'Resume', primary: true },
    mayWork && ['in_progress', 'on_hold'].includes(w.status) && { key: 'complete', label: 'Complete', primary: w.status === 'in_progress' },
    manage && w.status === 'completed' && { key: 'close', label: 'Verify and close', primary: true },
    manage && w.status === 'completed' && { key: 'reopen', label: 'Reopen' },
    manage && UNFINISHED.includes(w.status) && { key: 'cancel', label: w.status === 'requested' ? 'Reject' : 'Cancel', danger: true },
  ].filter(Boolean)) as any;

  const run = async (a: Act, body: object = {}) => {
    try { await post(`/work-orders/${w.id}/${a}`, body); message.success('Done'); setAct(null); reload(); } catch (e) { message.error(errorText(e)); }
  };
  const click = (a: Act) => {
    if (['accept', 'hold', 'complete', 'cancel'].includes(a)) return setAct(a);
    const text: Record<string, string> = {
      start: w.takes_asset_offline && ['available', 'in_use'].includes(w.asset_status) ? `${w.asset_no} will be marked under maintenance.` : 'Start work on this order?',
      resume: 'Resume work?', close: 'Confirm the work is done and close this work order. It becomes read-only.', reopen: 'Reopen for more work?',
    };
    modal.confirm({ title: buttons.find((b) => b.key === a)!.label, content: text[a], onOk: () => run(a) });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <Typography.Text type="secondary">{WO_TYPE[w.type]} work order{w.plan_name ? <> · from plan <Link to={`/maintenance-plans?highlight=${w.plan_id}`}>{w.plan_name}</Link></> : ''}</Typography.Text>
          <h2>{w.wo_no} · {w.title} <WoStatusTag status={w.status} /> <PriorityTag priority={w.priority} /></h2>
        </div>
        <Space wrap>
          {manage && !['closed', 'cancelled'].includes(w.status) && <Button icon={<EditOutlined />} onClick={() => setEditing(true)}>Edit</Button>}
          {buttons.map((b) => <Button key={b.key} type={b.primary ? 'primary' : 'default'} danger={b.danger} onClick={() => click(b.key)}>{b.label}</Button>)}
        </Space>
      </div>

      <Row gutter={16}>
        <Col xs={24} xl={16}>
          <Card size="small" style={{ marginBottom: 16 }}>
            <Descriptions size="small" column={{ xs: 1, md: 2 }} items={[
              { label: 'Asset', children: <><Link to={`/assets/${w.asset_id}`}>{w.asset_no} · {w.asset_name}</Link> <StatusTag status={w.asset_status} /></> },
              { label: 'Location', children: w.location_name ?? '-' },
              { label: 'Requested by', children: `${w.requested_by_name ?? 'system'} · ${dayjs(w.created_at).format('DD MMM YYYY HH:mm')}` },
              { label: 'Assigned to', children: w.assigned_to_name ?? '-' },
              { label: 'Needed by', children: w.due_date ? <Typography.Text type={w.overdue ? 'danger' : undefined}>{dayjs(w.due_date).format('DD MMM YYYY')}{w.overdue ? ' (overdue)' : ''}</Typography.Text> : '-' },
              ...(w.due_meter ? [{ label: 'Due at meter', children: `${Number(w.due_meter).toLocaleString('en-IN')} (${w.meter_key?.replace(/_/g, ' ')})` }] : []),
              ...(w.vendor ? [{ label: 'Vendor', children: w.vendor }] : []),
              { label: 'Out of service', children: w.takes_asset_offline ? 'Yes, while work is done' : 'No' },
              ...(w.started_at ? [{ label: 'Started', children: dayjs(w.started_at).format('DD MMM YYYY HH:mm') }] : []),
              ...(w.completed_at ? [{ label: 'Completed', children: dayjs(w.completed_at).format('DD MMM YYYY HH:mm') }] : []),
              ...(w.closed_at ? [{ label: 'Closed', children: dayjs(w.closed_at).format('DD MMM YYYY HH:mm') }] : []),
              ...(w.downtime_hours !== null && w.downtime_hours !== undefined ? [{ label: 'Downtime', children: `${Number(w.downtime_hours)} h` }] : []),
              ...(w.meter_reading ? [{ label: 'Meter at completion', children: `${Number(w.meter_reading).toLocaleString('en-IN')} (${w.meter_key?.replace(/_/g, ' ')})` }] : []),
              ...(w.failure_cause ? [{ label: 'Cause', children: w.failure_cause }] : []),
            ]} />
            {w.description && <Typography.Paragraph style={{ marginTop: 12, whiteSpace: 'pre-wrap' }}>{w.description}</Typography.Paragraph>}
            {w.resolution && <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}><b>Work done:</b> {w.resolution}</Typography.Paragraph>}
          </Card>

          <Checklist w={w} editable={mayWork && ['open', 'in_progress', 'on_hold'].includes(w.status)} onSaved={reload} />
          <Lines w={w} editable={editableLines} canAdd={recording} onChange={reload} />
        </Col>

        <Col xs={24} xl={8}>
          <Card size="small" title="Cost" style={{ marginBottom: 16 }}>
            <Descriptions size="small" column={1} items={[
              { label: `Labour (${Number(w.labour_hours)} h)`, children: money(w.labour_cost) || '₹0' },
              { label: 'Parts', children: money(w.parts_cost) || '₹0' },
              { label: 'Vendor', children: money(w.external_cost) || '₹0' },
              { label: <b>Total</b>, children: <b>{money(w.total_cost)}</b> },
            ]} />
          </Card>
          <Card size="small" title="Activity">
            {can.requestMaintenance(role) && !['closed', 'cancelled'].includes(w.status) && (
              <Space.Compact style={{ width: '100%', marginBottom: 16 }}>
                <Input placeholder="Add a comment" value={comment} onChange={(e) => setComment(e.target.value)}
                  onPressEnter={() => comment.trim() && post(`/work-orders/${w.id}/comments`, { text: comment }).then(() => { setComment(''); reload(); }).catch((e) => message.error(errorText(e)))} />
                <Button disabled={!comment.trim()} onClick={() => post(`/work-orders/${w.id}/comments`, { text: comment }).then(() => { setComment(''); reload(); }).catch((e) => message.error(errorText(e)))}>Post</Button>
              </Space.Compact>
            )}
            <Timeline items={w.events.map((e: any) => ({
              key: e.id,
              color: e.event_type === 'cancel' ? 'red' : e.event_type === 'complete' || e.event_type === 'close' ? 'green' : e.event_type === 'comment' ? 'gray' : 'blue',
              content: (
                <div>
                  <b>{EVENT_TEXT[e.event_type] ?? e.event_type}</b>{' '}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>{dayjs(e.at).format('DD MMM HH:mm')} · {e.actor_name ?? 'system'}</Typography.Text>
                  <EventText e={e} />
                </div>
              ),
            }))} />
          </Card>
        </Col>
      </Row>
      <ActionModal act={act} w={w} onClose={() => setAct(null)} run={run} />
      <EditModal open={editing} w={w} onClose={() => setEditing(false)} onDone={() => { setEditing(false); reload(); }} />
    </>
  );
}

function EventText({ e }: { e: any }) {
  const d = e.data ?? {};
  const text = e.event_type === 'comment' ? d.text
    : e.event_type === 'assigned' ? `to ${d.to}`
    : e.event_type === 'updated' ? d.fields?.replace(/_/g, ' ')
    : e.event_type === 'labour_added' || e.event_type === 'labour_removed' ? `${d.hours} h${d.rate ? ` at ${money(d.rate)}/h` : ''}`
    : e.event_type === 'part_added' ? `${d.quantity} × ${d.part}` : e.event_type === 'part_removed' ? d.part
    : e.event_type === 'complete' ? [d.resolution, d.next_due_date && `next service ${dayjs(d.next_due_date).format('DD MMM YYYY')}`].filter(Boolean).join(' · ')
    : d.reason ?? d.notes ?? d.plan;
  return text ? <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{text}</div> : null;
}

function Checklist({ w, editable, onSaved }: { w: any; editable: boolean; onSaved: () => void }) {
  const { message } = App.useApp();
  const [items, setItems] = useState<any[]>(w.checklist);
  useEffect(() => setItems(w.checklist), [w.checklist]);
  if (!w.checklist.length) return null;
  const dirty = JSON.stringify(items) !== JSON.stringify(w.checklist);
  const done = items.filter((i) => i.done).length;
  return (
    <Card size="small" title={`Checklist (${done}/${items.length})`} style={{ marginBottom: 16 }}
      extra={editable && <Button size="small" type="primary" disabled={!dirty} onClick={async () => {
        try { await put(`/work-orders/${w.id}/checklist`, { items: items.map((i) => ({ done: !!i.done, note: i.note || null })) }); message.success('Checklist saved'); onSaved(); }
        catch (e) { message.error(errorText(e)); }
      }}>Save checklist</Button>}>
      {items.map((i, k) => (
        <div key={k} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #f0f0f0', flexWrap: 'wrap' }}>
          <Checkbox checked={!!i.done} disabled={!editable} onChange={(e) => setItems(items.map((x, j) => (j === k ? { ...x, done: e.target.checked } : x)))}>
            {i.label}{i.required && <Typography.Text type="danger"> *</Typography.Text>}
          </Checkbox>
          {editable
            ? <Input size="small" placeholder="Note / reading" value={i.note ?? ''} style={{ maxWidth: 260, marginLeft: 'auto' }}
                onChange={(e) => setItems(items.map((x, j) => (j === k ? { ...x, note: e.target.value } : x)))} />
            : i.note && <Typography.Text type="secondary" style={{ marginLeft: 'auto' }}>{i.note}</Typography.Text>}
          {i.done_by && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{i.done_by} · {dayjs(i.done_at).format('DD MMM HH:mm')}</Typography.Text>}
        </div>
      ))}
    </Card>
  );
}

/** Labour and parts. Lines can be added until the order is closed, and removed until it is completed. */
function Lines({ w, editable, canAdd, onChange }: { w: any; editable: boolean; canAdd: boolean; onChange: () => void }) {
  const { message } = App.useApp();
  const users = useGet<any[]>(canAdd ? '/users' : null).data;
  const [labour] = Form.useForm();
  const [part] = Form.useForm();
  const remove = (kind: string, lineId: string) => del(`/work-orders/${w.id}/${kind}/${lineId}`).then(onChange).catch((e) => message.error(errorText(e)));
  const add = (kind: string, form: any) => async (v: any) => {
    try { await post(`/work-orders/${w.id}/${kind}`, { ...v, work_date: v.work_date?.format('YYYY-MM-DD') }); form.resetFields(); onChange(); }
    catch (e) { message.error(errorText(e)); }
  };
  return (
    <>
      <Card size="small" title="Labour" style={{ marginBottom: 16 }}>
        {w.labour.length ? (
          <Table size="small" rowKey="id" dataSource={w.labour} pagination={false} columns={[
            { title: 'Date', dataIndex: 'work_date', render: (d) => dayjs(d).format('DD MMM YYYY') },
            { title: 'Who', render: (r: any) => r.user_name ?? r.worker_name },
            { title: 'Hours', dataIndex: 'hours', align: 'right', render: Number },
            { title: 'Rate', dataIndex: 'rate', align: 'right', render: (v) => money(v) },
            { title: 'Amount', align: 'right', render: (r: any) => money(Number(r.hours) * Number(r.rate)) },
            { title: 'Notes', dataIndex: 'notes' },
            ...(editable ? [{ title: '', width: 40, render: (r: any) => <Button size="small" type="text" icon={<DeleteOutlined />} onClick={() => remove('labour', r.id)} /> }] : []),
          ]} />
        ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No labour logged" />}
        {canAdd && (
          <Form form={labour} layout="inline" style={{ marginTop: 12, rowGap: 8 }} onFinish={add('labour', labour)}>
            <Form.Item name="user_id"><Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Staff member" style={{ width: 180 }}
              options={users?.filter((u) => u.active).map((u) => ({ value: u.id, label: u.name }))} /></Form.Item>
            <Form.Item name="worker_name"><Input placeholder="or outside worker" style={{ width: 150 }} /></Form.Item>
            <Form.Item name="work_date"><DatePicker format="DD MMM YYYY" placeholder="Today" /></Form.Item>
            <Form.Item name="hours" rules={[{ required: true, message: 'Hours' }]}><InputNumber min={0.25} step={0.5} placeholder="Hours" /></Form.Item>
            <Form.Item name="rate"><InputNumber min={0} placeholder="Rate/h" /></Form.Item>
            <Form.Item name="notes"><Input placeholder="Notes" /></Form.Item>
            <Button htmlType="submit" icon={<PlusOutlined />}>Add</Button>
          </Form>
        )}
      </Card>
      <Card size="small" title="Parts and materials" style={{ marginBottom: 16 }}>
        {w.parts.length ? (
          <Table size="small" rowKey="id" dataSource={w.parts} pagination={false} columns={[
            { title: 'Part no.', dataIndex: 'part_no' },
            { title: 'Description', dataIndex: 'description' },
            { title: 'Qty', align: 'right', render: (r: any) => `${Number(r.quantity)}${r.unit ? ` ${r.unit}` : ''}` },
            { title: 'Unit cost', dataIndex: 'unit_cost', align: 'right', render: (v) => money(v) },
            { title: 'Amount', align: 'right', render: (r: any) => money(Number(r.quantity) * Number(r.unit_cost)) },
            ...(editable ? [{ title: '', width: 40, render: (r: any) => <Button size="small" type="text" icon={<DeleteOutlined />} onClick={() => remove('parts', r.id)} /> }] : []),
          ]} />
        ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No parts used" />}
        {canAdd && (
          <Form form={part} layout="inline" style={{ marginTop: 12, rowGap: 8 }} onFinish={add('parts', part)}>
            <Form.Item name="part_no"><Input placeholder="Part no." style={{ width: 120 }} /></Form.Item>
            <Form.Item name="description" rules={[{ required: true, message: 'Description' }]}><Input placeholder="Description" style={{ width: 220 }} /></Form.Item>
            <Form.Item name="quantity" rules={[{ required: true, message: 'Qty' }]}><InputNumber min={0.001} placeholder="Qty" /></Form.Item>
            <Form.Item name="unit"><Input placeholder="Unit" style={{ width: 80 }} /></Form.Item>
            <Form.Item name="unit_cost"><InputNumber min={0} placeholder="Unit cost" /></Form.Item>
            <Button htmlType="submit" icon={<PlusOutlined />}>Add</Button>
          </Form>
        )}
      </Card>
    </>
  );
}

function ActionModal({ act, w, onClose, run }: { act: Act | null; w: any; onClose: () => void; run: (a: Act, b?: object) => Promise<void> }) {
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const users = useGet<any[]>(act === 'accept' ? '/users' : null).data;
  useEffect(() => {
    form.resetFields();
    if (act === 'complete') form.setFieldsValue({ meter_key: w.meter_key ?? (w.meter_fields.length === 1 ? w.meter_fields[0].key : undefined) });
    if (act === 'accept') form.setFieldsValue({ assigned_to: w.assigned_to ?? undefined });
  }, [act, form, w]);
  const meterKey = Form.useWatch('meter_key', form);
  if (!act) return null;
  const meter = w.meter_fields.find((f: any) => f.key === meterKey);
  const titles: Record<string, string> = { accept: 'Accept request', hold: 'Put on hold', complete: 'Complete work order', cancel: w.status === 'requested' ? 'Reject request' : 'Cancel work order' };
  return (
    <Modal open title={titles[act]} onCancel={onClose} onOk={() => form.submit()} confirmLoading={busy} okButtonProps={{ danger: act === 'cancel' }}
      okText={act === 'cancel' ? (w.status === 'requested' ? 'Reject' : 'Cancel work order') : act === 'complete' ? 'Complete' : 'Save'}>
      <Form form={form} layout="vertical" onFinish={async (v) => { setBusy(true); try { await run(act, v); } finally { setBusy(false); } }}>
        {act === 'accept' && <Form.Item name="assigned_to" label="Assign to"><Select allowClear showSearch={{ optionFilterProp: 'label' }}
          options={users?.filter((u) => u.active && can.doMaintenance(u.role)).map((u) => ({ value: u.id, label: u.name }))} /></Form.Item>}
        {act === 'complete' && <>
          {w.checklist.some((i: any) => i.required && !i.done) && (
            <Typography.Paragraph type="danger">Some required checklist items are not ticked yet; save the checklist first.</Typography.Paragraph>
          )}
          <Form.Item name="resolution" label="Work done" rules={[{ required: true, message: 'Describe the work done' }]}><Input.TextArea rows={3} /></Form.Item>
          {w.type !== 'preventive' && <Form.Item name="failure_cause" label="Cause of the problem"><Select allowClear
            options={['Wear', 'Misuse / operator error', 'Lack of maintenance', 'Electrical fault', 'Manufacturing defect', 'Accident / damage', 'Unknown'].map((x) => ({ value: x, label: x }))} /></Form.Item>}
          {w.meter_fields.length > 0 && (
            <Space wrap>
              <Form.Item name="meter_key" label="Meter"><Select allowClear style={{ width: 200 }} options={w.meter_fields.map((f: any) => ({ value: f.key, label: f.label }))} /></Form.Item>
              <Form.Item name="meter_reading" label={`Reading now${meter?.unit ? ` (${meter.unit})` : ''}`}
                extra={meter && w.asset_attributes?.[meter.key] !== undefined ? `Last recorded ${Number(w.asset_attributes[meter.key]).toLocaleString('en-IN')}` : undefined}>
                <InputNumber min={0} style={{ width: 180 }} />
              </Form.Item>
            </Space>
          )}
          <Form.Item name="downtime_hours" label="Downtime (hours)" extra={w.takes_asset_offline ? 'Leave blank to count from when work started' : undefined}><InputNumber min={0} /></Form.Item>
          {w.plan_name && <Typography.Paragraph type="secondary">The plan's next service will be counted from today{w.meter_key ? ' and this meter reading' : ''}.</Typography.Paragraph>}
        </>}
        {act === 'hold' && <Form.Item name="notes" label="Why is it on hold?" rules={[{ required: true }]}><Input placeholder="e.g. waiting for parts" /></Form.Item>}
        {act === 'cancel' && <Form.Item name="reason" label="Reason" rules={[{ required: true }]}><Input.TextArea rows={2} /></Form.Item>}
      </Form>
    </Modal>
  );
}

function EditModal({ open, w, onClose, onDone }: { open: boolean; w: any; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const users = useGet<any[]>(open ? '/users' : null).data;
  return (
    <Modal open={open} title={`Edit ${w.wo_no}`} onCancel={onClose} onOk={() => form.submit()} destroyOnHidden width={640}
      afterOpenChange={(o) => o && form.setFieldsValue({ ...w, due_date: w.due_date ? dayjs(w.due_date) : null, external_cost: Number(w.external_cost),
        checklist: w.checklist.map((i: any) => ({ label: i.label, required: !!i.required })) })}>
      <Form form={form} layout="vertical" onFinish={async (v) => {
        try {
          await put(`/work-orders/${w.id}`, {
            ...v, due_date: v.due_date ? v.due_date.format('YYYY-MM-DD') : null, assigned_to: v.assigned_to ?? null,
            vendor: v.vendor || null, description: v.description || null, external_cost: v.external_cost ?? 0,
            // a completed order's checklist is a record of the work and is not edited here
            checklist: w.status === 'completed' ? undefined
              : (v.checklist ?? []).filter((i: any) => i?.label?.trim()).map((i: any) => ({ label: i.label.trim(), required: !!i.required })),
          });
          message.success('Saved'); onDone();
        } catch (e) { message.error(errorText(e)); }
      }}>
        <Form.Item name="title" label="Title" rules={[{ required: true }]}><Input /></Form.Item>
        <Form.Item name="description" label="Details"><Input.TextArea rows={3} /></Form.Item>
        <Space wrap>
          <Form.Item name="type" label="Type"><Select style={{ width: 160 }} options={Object.entries(WO_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Form.Item name="priority" label="Priority"><Select style={{ width: 130 }} options={Object.entries(PRIORITY).map(([value, p]) => ({ value, label: p.label }))} /></Form.Item>
          <Form.Item name="due_date" label="Needed by"><DatePicker format="DD MMM YYYY" /></Form.Item>
        </Space>
        <Space wrap>
          <Form.Item name="assigned_to" label="Assign to"><Select allowClear showSearch={{ optionFilterProp: 'label' }} style={{ width: 240 }}
            options={users?.filter((u) => u.active && can.doMaintenance(u.role)).map((u) => ({ value: u.id, label: u.name }))} /></Form.Item>
          <Form.Item name="vendor" label="Outside vendor"><Input style={{ width: 200 }} /></Form.Item>
          <Form.Item name="external_cost" label="Vendor cost (INR)"><InputNumber min={0} style={{ width: 150 }} /></Form.Item>
        </Space>
        {w.status !== 'completed' && <ChecklistEditor />}
        <Form.Item name="takes_asset_offline" valuePropName="checked"><Checkbox>Asset is out of service while the work is done</Checkbox></Form.Item>
        <Typography.Text type="secondary">Status: {WO_STATUS[w.status].label}</Typography.Text>
      </Form>
    </Modal>
  );
}
