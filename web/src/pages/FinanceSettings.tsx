import { useEffect, useState } from 'react';
import { Alert, App, Button, Card, Col, Form, Input, InputNumber, Row, Select, Space, Table, Typography } from 'antd';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, DEP_METHOD, errorText, put } from '../api';

const GL_FIELDS: [string, string, string][] = [
  ['asset', 'Fixed assets (cost)', 'Default for every category'],
  ['accum_dep', 'Accumulated depreciation', 'Default for every category'],
  ['dep_expense', 'Depreciation expense', 'Default for every category'],
  ['gain_loss', 'Gain / loss on disposal', ''],
  ['disposal_clearing', 'Disposal proceeds (clearing)', 'Debited with sale proceeds'],
  ['reval_reserve', 'Revaluation reserve', 'Credited with revaluation surplus'],
  ['reval_loss', 'Revaluation loss', 'Debited when a revaluation is below book value'],
];

export function FinanceSettingsPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data, reload } = useGet<any>('/settings/finance');
  const [form] = Form.useForm();
  const edit = can.manageFinance(user?.role);
  useEffect(() => { if (data) form.setFieldsValue(data); }, [data, form]);
  if (!data) return null;
  return (
    <>
      <div className="page-head"><h2>Finance settings</h2></div>
      {data.locked_until && <Alert type="info" showIcon style={{ marginBottom: 16 }}
        title={`Depreciation is posted up to ${dayjs(data.locked_until).format('DD MMM YYYY')}. The financial year and pro-rata rule cannot change until those runs are reversed.`} />}
      <Form form={form} layout="vertical" disabled={!edit} onFinish={async (v) => {
        try { await put('/settings/finance', v); message.success('Saved'); reload(); } catch (e) { message.error(errorText(e)); }
      }}>
        <Card size="small" title="Books and periods" style={{ marginBottom: 16 }}>
          <Row gutter={16}>
            <Col xs={24} md={6}><Form.Item name="fy_start_month" label="Financial year starts in"><Select options={Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: dayjs().month(i).format('MMMM') }))} /></Form.Item></Col>
            <Col xs={24} md={6}><Form.Item name="prorata" label="Part periods" extra="For additions and disposals"><Select options={[{ value: 'days', label: 'Pro-rata by days' }, { value: 'months', label: 'Pro-rata by months' }]} /></Form.Item></Col>
            <Col xs={24} md={6}><Form.Item name="tax_half_rate_days" label="Income Tax half rate if used under" extra="Days in the year of purchase (Income Tax Act: 180)"><InputNumber min={0} max={366} addonAfter="days" style={{ width: '100%' }} /></Form.Item></Col>
            <Col xs={12} md={3}><Form.Item name="company_code" label="Company code" rules={[{ required: true }]}><Input /></Form.Item></Col>
            <Col xs={12} md={3}><Form.Item name="currency" label="Currency" rules={[{ required: true, len: 3 }]}><Input maxLength={3} /></Form.Item></Col>
          </Row>
          <Typography.Text type="secondary">Company book: Companies Act Schedule II (method, useful life and salvage per category below). Income Tax book: block of assets at the rates below. Depreciation runs monthly.</Typography.Text>
        </Card>
        <Card size="small" title="General ledger accounts" style={{ marginBottom: 16 }} extra={<Typography.Text type="secondary">Use the account numbers or names of your SAP / ERPNext chart of accounts</Typography.Text>}>
          <Row gutter={16}>
            {GL_FIELDS.map(([k, label, extra]) => (
              <Col key={k} xs={24} md={12} lg={8}><Form.Item name={['gl', k]} label={label} extra={extra || undefined} rules={[{ required: true }]}><Input /></Form.Item></Col>
            ))}
          </Row>
        </Card>
        {edit && <Button type="primary" htmlType="submit" style={{ marginBottom: 24 }}>Save settings</Button>}
      </Form>
      <CategoryRates edit={edit} defaults={data.gl} />
    </>
  );
}

/** Depreciation, tax rate and GL accounts per category, edited row by row. */
function CategoryRates({ edit, defaults }: { edit: boolean; defaults: any }) {
  const { message } = App.useApp();
  const { data, reload, loading } = useGet<any[]>('/finance/categories');
  const [rows, setRows] = useState<any[]>([]);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  useEffect(() => { setRows(data ?? []); setDirty(new Set()); }, [data]);
  const set = (id: string, patch: any) => { setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r))); setDirty((d) => new Set(d).add(id)); };
  const save = async () => {
    try {
      for (const r of rows.filter((x) => dirty.has(x.id))) {
        await put(`/finance/categories/${r.id}`, { depreciation_method: r.depreciation_method, useful_life_months: r.useful_life_months ?? null,
          salvage_percent: r.salvage_percent, tax_rate_percent: r.tax_rate_percent, gl_asset: r.gl_asset, gl_accum_dep: r.gl_accum_dep, gl_dep_expense: r.gl_dep_expense });
      }
      message.success('Categories saved'); reload();
    } catch (e) { message.error(errorText(e)); }
  };
  const gl = (k: string, ph: string) => (v: string, r: any) => <Input size="small" disabled={!edit} value={v ?? ''} placeholder={ph} onChange={(e) => set(r.id, { [k]: e.target.value })} />;
  return (
    <Card size="small" title="Categories" extra={edit && <Button type="primary" disabled={!dirty.size} onClick={save}>Save {dirty.size || ''} changed</Button>}>
      <Typography.Paragraph type="secondary">Blank accounts use the defaults above (sub-categories use their parent's first). Individual assets can override the method, life and salvage on their edit page.</Typography.Paragraph>
      <Table size="small" rowKey="id" loading={loading} dataSource={rows} pagination={false} scroll={{ x: 1350 }} columns={[
        { title: 'Category', fixed: 'left', width: 170, render: (r: any) => (r.parent_name ? <span style={{ paddingLeft: 14 }}>› {r.name}</span> : <b>{r.name}</b>) },
        { title: 'Method (company book)', width: 200, dataIndex: 'depreciation_method', render: (v, r: any) => <Select size="small" disabled={!edit} value={v} style={{ width: '100%' }}
          onChange={(m) => set(r.id, { depreciation_method: m })} options={Object.entries(DEP_METHOD).map(([value, label]) => ({ value, label }))} /> },
        { title: 'Useful life', width: 110, dataIndex: 'useful_life_months', render: (v, r: any) => <InputNumber size="small" disabled={!edit || r.depreciation_method === 'none'} min={0.5} step={0.5}
          value={v ? v / 12 : null} addonAfter="yrs" onChange={(y) => set(r.id, { useful_life_months: y ? Math.round(Number(y) * 12) : null })} /> },
        { title: 'Salvage', width: 100, dataIndex: 'salvage_percent', render: (v, r: any) => <InputNumber size="small" disabled={!edit} min={0} max={100} value={v} addonAfter="%" onChange={(x) => set(r.id, { salvage_percent: x ?? 0 })} /> },
        { title: 'Income Tax rate', width: 110, dataIndex: 'tax_rate_percent', render: (v, r: any) => <InputNumber size="small" disabled={!edit} min={0} max={100} value={v} addonAfter="%" onChange={(x) => set(r.id, { tax_rate_percent: x ?? 0 })} /> },
        { title: 'GL: asset', width: 180, dataIndex: 'gl_asset', render: gl('gl_asset', defaults.asset) },
        { title: 'GL: accumulated dep.', width: 200, dataIndex: 'gl_accum_dep', render: gl('gl_accum_dep', defaults.accum_dep) },
        { title: 'GL: depreciation expense', width: 200, dataIndex: 'gl_dep_expense', render: gl('gl_dep_expense', defaults.dep_expense) },
      ]} />
      <Space style={{ marginTop: 8 }}><Typography.Text type="secondary">Land is normally "Not depreciated" with a 0% tax rate.</Typography.Text></Space>
    </Card>
  );
}
