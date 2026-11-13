import { useState } from 'react';
import { App, Button, Card, Col, Empty, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Table, Typography } from 'antd';
import { PlusOutlined, DashboardOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, money, post, WO_TYPE } from '../api';
import { DueTag, PriorityTag, WoStatusTag } from '../components/StatusTag';
import { nextDueText, PlanModal, scheduleText } from './MaintenancePlans';
import { WorkOrderModal } from './WorkOrders';

/** The asset page's Maintenance tab: meters, plans, work orders and what maintenance has cost. */
export function AssetMaintenance({ asset, onChange }: { asset: any; onChange: () => void }) {
  const { user } = useAuth();
  const nav = useNavigate();
  const { data: m, reload } = useGet<any>(`/assets/${asset.id}/maintenance`);
  const readings = useGet<any[]>(`/assets/${asset.id}/meter-readings`);
  const [plan, setPlan] = useState<any | null>(null);
  const [newWo, setNewWo] = useState(false);
  const [reading, setReading] = useState(false);
  if (!m) return null;
  const role = user?.role;
  const live = asset.status !== 'disposed';
  const refresh = () => { reload(); readings.reload(); onChange(); };

  return (
    <>
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Maintenance cost, 12 months" value={money(m.totals.cost_12m) || '₹0'} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Maintenance cost, all time" value={money(m.totals.cost_total) || '₹0'} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Downtime" value={Number(m.totals.downtime_hours)} suffix="h" /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Breakdowns" value={m.totals.breakdowns} /></Card></Col>
      </Row>

      {m.meter_fields.length > 0 && (
        <Card size="small" title="Meters" style={{ marginBottom: 16 }}
          extra={can.doMaintenance(role) && live && <Button size="small" icon={<DashboardOutlined />} onClick={() => setReading(true)}>Record reading</Button>}>
          <Space size="large" wrap>
            {m.meter_fields.map((f: any) => (
              <Statistic key={f.key} title={f.label} value={f.current ?? '-'} suffix={f.current !== null ? f.unit : undefined}
                formatter={(v) => (typeof v === 'number' ? v.toLocaleString('en-IN') : v)} />
            ))}
          </Space>
          {(readings.data?.length ?? 0) > 0 && (
            <Table size="small" rowKey="id" style={{ marginTop: 12 }} dataSource={readings.data} pagination={{ pageSize: 5, hideOnSinglePage: true }} columns={[
              { title: 'When', dataIndex: 'read_at', render: (d) => dayjs(d).format('DD MMM YYYY HH:mm') },
              { title: 'Meter', dataIndex: 'meter_key', render: (k) => m.meter_fields.find((f: any) => f.key === k)?.label ?? k },
              { title: 'Reading', dataIndex: 'value', align: 'right', render: (v) => Number(v).toLocaleString('en-IN') },
              { title: 'Source', dataIndex: 'source', render: (s) => s.replace('_', ' ') },
              { title: 'By', dataIndex: 'recorded_by_name' },
              { title: 'Notes', dataIndex: 'notes' },
            ]} />
          )}
        </Card>
      )}

      <Card size="small" title="Maintenance plans" style={{ marginBottom: 16 }}
        extra={can.manageMaintenance(role) && live && <Button size="small" icon={<PlusOutlined />} onClick={() => setPlan({ asset_ids: [asset.id] })}>New plan</Button>}>
        {m.plans.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No preventive maintenance planned" /> : (
          <Table size="small" rowKey="id" dataSource={m.plans} pagination={false} columns={[
            { title: 'Plan', render: (r: any) => <>{r.name}<div className="muted" style={{ fontSize: 12 }}>{scheduleText(r)}</div></> },
            { title: 'Last done', render: (r: any) => (r.last_done_date ? dayjs(r.last_done_date).format('DD MMM YYYY') : '-') },
            { title: 'Next due', render: (r: any) => nextDueText(r) },
            { title: 'State', dataIndex: 'due_state', render: (s) => <DueTag state={s} /> },
            { title: 'Work order', render: (r: any) => (r.open_work_order_id ? <Link to={`/work-orders/${r.open_work_order_id}`}>{r.open_work_order_no}</Link> : '') },
            ...(can.manageMaintenance(role) ? [{ title: '', render: (r: any) => <Button size="small" onClick={() => setPlan(r)}>Edit</Button> }] : []),
          ]} />
        )}
      </Card>

      <Card size="small" title="Work orders"
        extra={can.requestMaintenance(role) && live && <Button size="small" icon={<PlusOutlined />} onClick={() => setNewWo(true)}>
          {can.manageMaintenance(role) ? 'New work order' : 'Request maintenance'}</Button>}>
        {m.work_orders.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No work orders yet" /> : (
          <Table size="small" rowKey="id" dataSource={m.work_orders} pagination={{ pageSize: 10, hideOnSinglePage: true }}
            onRow={(r: any) => ({ onClick: () => nav(`/work-orders/${r.id}`), style: { cursor: 'pointer' } })} columns={[
              { title: 'WO no.', dataIndex: 'wo_no', render: (v, r: any) => <Link to={`/work-orders/${r.id}`}>{v}</Link> },
              { title: 'Title', dataIndex: 'title' },
              { title: 'Type', dataIndex: 'type', render: (t) => WO_TYPE[t] },
              { title: 'Priority', dataIndex: 'priority', render: (p) => <PriorityTag priority={p} /> },
              { title: 'Status', dataIndex: 'status', render: (s) => <WoStatusTag status={s} /> },
              { title: 'Raised', dataIndex: 'created_at', render: (d) => dayjs(d).format('DD MMM YYYY') },
              { title: 'Cost', align: 'right', render: (r: any) => money(Number(r.labour_cost) + Number(r.parts_cost) + Number(r.external_cost)) },
            ]} />
        )}
      </Card>

      <PlanModal plan={plan} onClose={() => setPlan(null)} onDone={() => { setPlan(null); refresh(); }} />
      <WorkOrderModal open={newWo} assetId={asset.id} onClose={() => setNewWo(false)} onDone={(w) => { setNewWo(false); nav(`/work-orders/${w.id}`); }} />
      <MeterModal open={reading} asset={asset} meters={m.meter_fields} onClose={() => setReading(false)} onDone={() => { setReading(false); refresh(); }} />
    </>
  );
}

function MeterModal({ open, asset, meters, onClose, onDone }: { open: boolean; asset: any; meters: any[]; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const key = Form.useWatch('meter_key', form);
  const f = meters.find((x) => x.key === key);
  return (
    <Modal open={open} title={`Record meter reading · ${asset.asset_no}`} onCancel={onClose} onOk={() => form.submit()} destroyOnHidden
      afterOpenChange={(o) => o && form.setFieldsValue({ meter_key: meters[0]?.key })}>
      <Form form={form} layout="vertical" onFinish={async (v) => {
        try { await post(`/assets/${asset.id}/meter-readings`, v); message.success('Reading saved'); onDone(); } catch (e) { message.error(errorText(e)); }
      }}>
        <Form.Item name="meter_key" label="Meter" rules={[{ required: true }]}><Select options={meters.map((x) => ({ value: x.key, label: x.label }))} /></Form.Item>
        <Form.Item name="value" label={`Reading${f?.unit ? ` (${f.unit})` : ''}`} rules={[{ required: true }]}
          extra={f?.current !== null && f?.current !== undefined ? `Last recorded ${Number(f.current).toLocaleString('en-IN')}. Readings cannot go down.` : undefined}>
          <InputNumber min={f?.current ?? 0} style={{ width: 200 }} />
        </Form.Item>
        <Form.Item name="notes" label="Notes"><Input /></Form.Item>
        <Typography.Text type="secondary">Plans that run on this meter become due when it reaches their service point.</Typography.Text>
      </Form>
    </Modal>
  );
}
