import { useState } from 'react';
import { App, Button, Card, DatePicker, Segmented, Select, Space, Table, Tabs, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useGet } from '../hooks';
import { DEP_METHOD, download, errorText, money } from '../api';

const n2 = (v: unknown) => (Number(v) ? money(v) : '–');

/** Financial years offered in pickers: the current one and the nine before it. */
function useYears() {
  const s = useGet<any>('/settings/finance').data;
  const start = s?.fy_start_month ?? 4;
  const now = dayjs();
  const current = now.month() + 1 >= start ? now.year() : now.year() - 1;
  const label = (y: number) => (start === 1 ? String(y) : `${y}-${String((y + 1) % 100).padStart(2, '0')}`);
  return { current, options: Array.from({ length: 10 }, (_, i) => current - i).map((y) => ({ value: y, label: `FY ${label(y)}` })) };
}

function Export({ path, name }: { path: string; name: string }) {
  const { message } = App.useApp();
  return <Button icon={<DownloadOutlined />} onClick={() => download(path, name).catch((e) => message.error(errorText(e)))}>Export CSV</Button>;
}

export function FinanceReportsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'schedule';
  return (
    <>
      <div className="page-head"><h2>Finance reports</h2></div>
      <Tabs activeKey={tab} onChange={(k) => setParams({ tab: k })} items={[
        { key: 'schedule', label: 'Fixed asset schedule', children: <Schedule /> },
        { key: 'by', label: 'Depreciation by…', children: <ByGroup /> },
        { key: 'register', label: 'Asset register', children: <Register /> },
        { key: 'tax', label: 'Income Tax', children: <Tax /> },
      ]} />
    </>
  );
}

function Schedule() {
  const { current, options } = useYears();
  const [fy, setFy] = useState<number>(current);
  const { data, loading } = useGet<any>(`/reports/fixed-asset-schedule?fy=${fy}`);
  const rows = data ? [...data.rows, { ...data.total, total: true }] : [];
  const cell = (k: string) => ({ dataIndex: k, align: 'right' as const, render: (v: number, r: any) => (r.total ? <b>{n2(v)}</b> : n2(v)) });
  return (
    <Card size="small" title={`Fixed asset schedule · ${data?.label ?? ''}`} extra={<Space wrap>
      <Select value={fy} onChange={setFy} options={options} style={{ width: 140 }} />
      <Export path={`/reports/fixed-asset-schedule?fy=${fy}&format=csv`} name="fixed-asset-schedule.csv" />
    </Space>}>
      <Typography.Paragraph type="secondary">Company book. Gross block includes revaluations; accumulated depreciation on revalued assets is eliminated at the revaluation date.</Typography.Paragraph>
      <Table size="small" rowKey="category" loading={loading} dataSource={rows} pagination={false} scroll={{ x: 1500 }} bordered
        rowClassName={(r: any) => (r.total ? 'total-row' : '')}
        columns={[
          { title: 'Category', dataIndex: 'category', fixed: 'left', width: 180, render: (v, r: any) => (r.total ? <b>{v}</b> : v) },
          { title: 'Gross block', children: [
            { title: 'Opening', ...cell('gross_open') }, { title: 'Additions', ...cell('additions') }, { title: 'Revaluation', ...cell('revaluation') },
            { title: 'Deletions', ...cell('deletions') }, { title: 'Closing', ...cell('gross_close') },
          ] },
          { title: 'Accumulated depreciation', children: [
            { title: 'Opening', ...cell('accum_open') }, { title: 'For the year', ...cell('depreciation') }, { title: 'On revaluation', ...cell('accum_eliminated') },
            { title: 'On deletions', ...cell('accum_on_deletions') }, { title: 'Closing', ...cell('accum_close') },
          ] },
          { title: 'Net block', children: [{ title: 'Opening', ...cell('net_open') }, { title: 'Closing', ...cell('net_close') }] },
        ]} />
    </Card>
  );
}

function ByGroup() {
  const { current, options } = useYears();
  const [fy, setFy] = useState<number>(current);
  const [group, setGroup] = useState('category');
  const { data, loading } = useGet<any>(`/reports/depreciation?fy=${fy}&group=${group}`);
  const name = { category: 'Category', department: 'Department', cost_center: 'Cost centre' }[group];
  return (
    <Card size="small" title={`Depreciation by ${name?.toLowerCase()} · ${data?.label ?? ''}`} extra={<Space wrap>
      <Segmented value={group} onChange={(v) => setGroup(v as string)} options={[{ value: 'category', label: 'Category' }, { value: 'department', label: 'Department' }, { value: 'cost_center', label: 'Cost centre' }]} />
      <Select value={fy} onChange={setFy} options={options} style={{ width: 140 }} />
      <Export path={`/reports/depreciation?fy=${fy}&group=${group}&format=csv`} name="depreciation.csv" />
    </Space>}>
      <Table size="small" rowKey="group" loading={loading} dataSource={data ? [...data.rows, { ...data.total, total: true }] : []} pagination={false}
        columns={[
          { title: name, dataIndex: 'group', render: (v, r: any) => (r.total ? <b>{v}</b> : v) },
          { title: 'Assets', dataIndex: 'assets', align: 'right' },
          { title: 'Depreciation', dataIndex: 'depreciation', align: 'right', render: (v, r: any) => (r.total ? <b>{money(v)}</b> : money(v)) },
          { title: 'Net block at year end', dataIndex: 'net_close', align: 'right', render: (v, r: any) => (r.total ? <b>{money(v)}</b> : money(v)) },
        ]} />
    </Card>
  );
}

function Register() {
  const [asOf, setAsOf] = useState(dayjs());
  const { data, loading } = useGet<any>(`/reports/asset-register?as_of=${asOf.format('YYYY-MM-DD')}`);
  return (
    <Card size="small" title={`Asset register on ${asOf.format('DD MMM YYYY')}`} extra={<Space wrap>
      <DatePicker value={asOf} onChange={(v) => v && setAsOf(v)} format="DD MMM YYYY" allowClear={false} />
      <Export path={`/reports/asset-register?as_of=${asOf.format('YYYY-MM-DD')}&format=csv`} name="asset-register.csv" />
    </Space>}>
      <Table size="small" rowKey="id" loading={loading} dataSource={data?.rows} pagination={{ pageSize: 50, hideOnSinglePage: true }} scroll={{ x: 1000 }}
        summary={() => data && (
          <Table.Summary.Row>
            <Table.Summary.Cell index={0} colSpan={4}><b>Total ({data.rows.length} assets)</b></Table.Summary.Cell>
            <Table.Summary.Cell index={4} align="right"><b>{money(data.total.cost)}</b></Table.Summary.Cell>
            <Table.Summary.Cell index={5} align="right"><b>{money(data.total.accum)}</b></Table.Summary.Cell>
            <Table.Summary.Cell index={6} align="right"><b>{money(data.total.book)}</b></Table.Summary.Cell>
          </Table.Summary.Row>
        )}
        columns={[
          { title: 'Asset', render: (r: any) => <><Link to={`/assets/${r.id}`}>{r.asset_no}</Link><div className="muted" style={{ fontSize: 12 }}>{r.name}</div></> },
          { title: 'Category', dataIndex: 'category' },
          { title: 'Capitalised', dataIndex: 'capitalised', render: (d) => (d ? dayjs(d).format('DD MMM YYYY') : '-') },
          { title: 'Method', dataIndex: 'method', render: (m, r: any) => <>{DEP_METHOD[m]}{r.warning && <div><Typography.Text type="warning" style={{ fontSize: 12 }}>{r.warning}</Typography.Text></div>}</> },
          { title: 'Cost', dataIndex: 'cost', align: 'right', render: (v) => money(v) },
          { title: 'Accumulated dep.', dataIndex: 'accum', align: 'right', render: (v) => money(v) },
          { title: 'Book value', dataIndex: 'book', align: 'right', render: (v) => <b>{money(v)}</b> },
        ]} />
    </Card>
  );
}

function Tax() {
  const { current, options } = useYears();
  const [fy, setFy] = useState<number>(current);
  const { data, loading } = useGet<any>(`/reports/tax-depreciation?fy=${fy}`);
  const rows = data ? [...data.rows, { ...data.total, rate: 'Total', total: true }] : [];
  const cell = (k: string) => ({ dataIndex: k, align: 'right' as const, render: (v: number, r: any) => (r.total ? <b>{n2(v)}</b> : n2(v)) });
  return (
    <Card size="small" title={`Income Tax depreciation · ${data?.label ?? ''}`} extra={<Space wrap>
      <Select value={fy} onChange={setFy} options={options} style={{ width: 140 }} />
      <Export path={`/reports/tax-depreciation?fy=${fy}&format=csv`} name="tax-depreciation.csv" />
    </Space>}>
      <Typography.Paragraph type="secondary">
        Block of assets, written down value. Assets put to use for less than {data?.half_rate_days ?? 180} days in the year get half the rate. Sale proceeds
        reduce the block; if they exceed it, or the block ends, the difference is a short-term capital gain or loss. Opening WDV is built from the assets in
        this register; check it against your tax records for assets bought before the register started.
      </Typography.Paragraph>
      <Table size="small" rowKey={(r: any) => String(r.rate)} loading={loading} dataSource={rows} pagination={false} scroll={{ x: 1100 }} bordered
        columns={[
          { title: 'Block', dataIndex: 'rate', render: (v, r: any) => (r.total ? <b>Total</b> : `${v}%`) },
          { title: 'Opening WDV', ...cell('opening') },
          { title: `Additions (${data?.half_rate_days ?? 180}+ days)`, ...cell('additions_full') },
          { title: `Additions (under ${data?.half_rate_days ?? 180} days)`, ...cell('additions_half') },
          { title: 'Sale proceeds', ...cell('deletions') },
          { title: 'Depreciation', ...cell('depreciation') },
          { title: 'Closing WDV', ...cell('closing') },
          { title: 'ST capital gain', ...cell('short_term_gain') },
          { title: 'ST capital loss', ...cell('short_term_loss') },
        ]} />
    </Card>
  );
}
