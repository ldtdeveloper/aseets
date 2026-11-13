import { useState } from 'react';
import { Alert, App, Button, Card, Col, DatePicker, Descriptions, Form, Input, InputNumber, Modal, Row, Statistic, Table, Tabs, Typography } from 'antd';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, DEP_METHOD, errorText, money, post } from '../api';

/** The asset page's Depreciation tab: book value in both books, schedules, posted charges and revaluations. */
export function AssetDepreciation({ asset, onChange }: { asset: any; onChange: () => void }) {
  const { user } = useAuth();
  const { data: d, reload } = useGet<any>(`/assets/${asset.id}/depreciation`);
  const [revalue, setRevalue] = useState(false);
  if (!d) return null;
  const c = d.company;
  const tax = d.tax_schedule.at(-1);

  return (
    <>
      {c.warning && asset.status !== 'disposed' && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={`Not depreciated correctly: ${c.warning}`}
        description="Set the cost, capitalisation date, and the category's or this asset's method and useful life." />}
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title={asset.status === 'disposed' ? 'Book value at disposal' : 'Book value today'}
          value={money(asset.status === 'disposed' ? d.disposal?.book : c.book) || '₹0'} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Accumulated depreciation" value={money(asset.status === 'disposed' ? d.disposal?.accum : c.accum) || '₹0'} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Charged to date" value={money(c.charged) || '₹0'} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Income Tax WDV (notional)" value={money(tax?.closing) || '₹0'} /></Card></Col>
      </Row>
      <Card size="small" style={{ marginBottom: 16 }} extra={can.manageFinance(user?.role) && d.can_revalue && asset.status !== 'disposed' && <Button size="small" onClick={() => setRevalue(true)}>Revalue</Button>}>
        <Descriptions size="small" column={{ xs: 1, md: 2, lg: 3 }} items={[
          { label: 'Method', children: DEP_METHOD[d.method] + (c.method !== d.method ? ` (using ${DEP_METHOD[c.method]})` : '') },
          { label: 'Useful life', children: d.life_months ? `${+(d.life_months / 12).toFixed(2)} years` : '-' },
          { label: 'Salvage', children: `${d.salvage_percent}%` },
          ...(d.wdv_rate ? [{ label: 'WDV rate', children: `${d.wdv_rate}% a year` }] : []),
          ...(d.uop ? [{ label: 'Units of production', children: d.uop.meter_key ? `${Number(d.uop.total_units).toLocaleString('en-IN')} ${d.uop.meter_key.replace(/_/g, ' ')} in total` : 'not set up' }] : []),
          { label: 'Income Tax block', children: `${d.tax_rate}% WDV` },
          { label: 'Posted in runs', children: money(d.posted) || '₹0' },
          ...(d.disposal ? [{ label: 'Disposal', children: <>Proceeds {money(d.disposal.proceeds) || '₹0'}, {d.disposal.gain_loss >= 0 ? 'gain' : 'loss'} <b style={{ color: d.disposal.gain_loss < 0 ? '#B8324B' : '#0B6E70' }}>{money(Math.abs(d.disposal.gain_loss))}</b></> }] : []),
        ]} />
      </Card>
      <Tabs size="small" items={[
        { key: 'company', label: 'Company book by year', children: (
          <Table size="small" rowKey="fy" dataSource={d.company_schedule} pagination={false} locale={{ emptyText: 'Nothing to depreciate' }} columns={[
            { title: 'Financial year', dataIndex: 'fy', render: (v, r: any) => <>{v}{r.partial && <Typography.Text type="secondary"> (to date)</Typography.Text>}</> },
            { title: 'Opening', dataIndex: 'opening', align: 'right', render: (v) => money(v) },
            { title: 'Revaluation', dataIndex: 'revaluation', align: 'right', render: (v) => (v ? money(v) : '') },
            { title: 'Depreciation', dataIndex: 'depreciation', align: 'right', render: (v) => money(v) },
            { title: 'Closing', dataIndex: 'closing', align: 'right', render: (v) => <b>{money(v)}</b> },
          ]} />
        ) },
        { key: 'tax', label: 'Income Tax by year', children: (
          <>
            <Typography.Paragraph type="secondary">For information: the return is filed per block of assets (Finance reports › Income Tax).</Typography.Paragraph>
            <Table size="small" rowKey="fy" dataSource={d.tax_schedule} pagination={false} locale={{ emptyText: 'Not depreciable for tax' }} columns={[
              { title: 'Financial year', dataIndex: 'fy' },
              { title: 'Opening WDV', dataIndex: 'opening', align: 'right', render: (v) => money(v) },
              { title: 'Addition', dataIndex: 'addition', align: 'right', render: (v, r: any) => (v ? <>{money(v)}{r.half_rate && <Typography.Text type="secondary"> (half rate)</Typography.Text>}</> : '') },
              { title: 'Depreciation', dataIndex: 'depreciation', align: 'right', render: (v) => money(v) },
              { title: 'Closing WDV', dataIndex: 'closing', align: 'right', render: (v, r: any) => (r.disposed ? 'Sold' : <b>{money(v)}</b>) },
            ]} />
          </>
        ) },
        { key: 'posted', label: `Posted (${d.entries.length})`, children: (
          <Table size="small" rowKey="period_start" dataSource={d.entries} pagination={{ pageSize: 12, hideOnSinglePage: true }} locale={{ emptyText: 'No depreciation posted yet' }} columns={[
            { title: 'Month', dataIndex: 'period_start', render: (v) => dayjs(v).format('MMM YYYY') },
            { title: 'Charged', dataIndex: 'amount', align: 'right', render: (v) => money(v) },
            { title: 'Book value after', dataIndex: 'book_after', align: 'right', render: (v) => money(v) },
          ]} />
        ) },
        ...(d.revaluations.length ? [{ key: 'reval', label: `Revaluations (${d.revaluations.length})`, children: (
          <Table size="small" rowKey="id" dataSource={d.revaluations} pagination={false} columns={[
            { title: 'Date', dataIndex: 'revaluation_date', render: (v) => dayjs(v).format('DD MMM YYYY') },
            { title: 'Book value before', dataIndex: 'book_before', align: 'right', render: (v) => money(v) },
            { title: 'New value', dataIndex: 'new_value', align: 'right', render: (v) => money(v) },
            { title: 'Surplus', dataIndex: 'surplus', align: 'right', render: (v) => <span style={{ color: v < 0 ? '#B8324B' : undefined }}>{money(v)}</span> },
            { title: 'Valuer', dataIndex: 'valuer' }, { title: 'Basis', dataIndex: 'reason' },
          ]} />
        ) }] : []),
      ]} />
      <RevalueModal open={revalue} asset={asset} lockedUntil={d.locked_until} book={c.book} onClose={() => setRevalue(false)} onDone={() => { setRevalue(false); reload(); onChange(); }} />
    </>
  );
}

function RevalueModal({ open, asset, lockedUntil, book, onClose, onDone }: { open: boolean; asset: any; lockedUntil: string | null; book: number; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const value = Form.useWatch('new_value', form);
  return (
    <Modal open={open} title={`Revalue ${asset.asset_no}`} onCancel={onClose} onOk={() => form.submit()} okText="Revalue" destroyOnHidden>
      <Typography.Paragraph type="secondary">
        From the revaluation date the asset is carried at the new value and depreciated over its remaining life. Accumulated depreciation to that date is
        eliminated; the difference to book value goes to the revaluation reserve (or to revaluation loss if lower).
      </Typography.Paragraph>
      <Form form={form} layout="vertical" initialValues={{ date: dayjs() }} onFinish={async (v) => {
        try { await post(`/assets/${asset.id}/revalue`, { ...v, date: v.date.format('YYYY-MM-DD') }); message.success('Revalued'); onDone(); } catch (e) { message.error(errorText(e)); }
      }}>
        <Form.Item name="date" label="Revaluation date" rules={[{ required: true }]} extra={lockedUntil ? `Must be after ${dayjs(lockedUntil).format('DD MMM YYYY')} (posted)` : undefined}>
          <DatePicker format="DD MMM YYYY" disabledDate={(d) => d.isAfter(dayjs()) || (!!lockedUntil && !d.isAfter(dayjs(lockedUntil)))} />
        </Form.Item>
        <Form.Item name="new_value" label="Fair value (INR)" rules={[{ required: true }]} extra={`Book value today ${money(book) || '₹0'}`}>
          <InputNumber min={0} style={{ width: 220 }} formatter={(v) => (v ? Number(v).toLocaleString('en-IN') : '')} parser={(v) => Number((v ?? '').replace(/,/g, '')) as any} />
        </Form.Item>
        {value !== undefined && value !== null && <Typography.Paragraph>Surplus (approx.): <b>{money(Number(value) - book)}</b></Typography.Paragraph>}
        <Form.Item name="valuer" label="Valuer"><Input placeholder="Registered valuer" /></Form.Item>
        <Form.Item name="reason" label="Basis of valuation" rules={[{ required: true }]}><Input.TextArea rows={2} placeholder="e.g. Valuation report no. … dated …" /></Form.Item>
      </Form>
    </Modal>
  );
}
