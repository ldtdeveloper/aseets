import { Card, Col, List, Row, Segmented, Table, Tag, Typography } from 'antd';
import {
  AppstoreOutlined, WalletOutlined, ToolOutlined, ClockCircleOutlined, InboxOutlined, FileDoneOutlined, WarningOutlined, LineChartOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import dayjs from 'dayjs';
import { useState, type ReactNode } from 'react';
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { useGet } from '../hooks';
import { money, STATUS, WO_TYPE } from '../api';
import { AssetDot, BaseMap, FitTo, StatusLegend } from '../components/FleetMap';

const EVENT_LABEL: Record<string, string> = {
  registered: 'Registered', tagged: 'Tagged', assigned: 'Assigned', returned: 'Returned', transferred: 'Transferred',
  updated: 'Updated', maintenance_started: 'Sent for maintenance', maintenance_completed: 'Back from maintenance',
  disposed: 'Disposed', marked_lost: 'Marked lost', found: 'Found', document_added: 'Document added', status_changed: 'Status changed',
  maintenance_requested: 'Maintenance requested', maintenance_request_rejected: 'Maintenance request rejected',
  work_order_created: 'Work order created', work_order_completed: 'Work order completed', maintenance_plan_added: 'Maintenance plan added',
  meter_reading: 'Meter reading',
};
export { EVENT_LABEL };

/** Chart series colours, in fixed order (validated categorical palette, light surface). */
/** Brand series, validated for colour-blind separation on the light surface: indigo, saffron, teal, rose, gold. */
const SERIES = ['#4356B8', '#F28C28', '#00999B', '#D9455F', '#D49B00'];
/** Each asset status keeps its colour whatever the counts are. */
const STATUS_COLOR: Record<string, string> = { available: SERIES[2], in_use: SERIES[0], under_maintenance: SERIES[1], in_transit: SERIES[4], lost: SERIES[3] };
const INK = '#52514e';
const GRID = '#e8e8e6';

/** ₹26.0 Cr, ₹4.5 L, ₹12,000: short enough for a tile or an axis. */
function inr(v: unknown) {
  const n = Number(v ?? 0);
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(n >= 1e9 ? 0 : 1)} Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
  if (n >= 1e3) return `₹${(n / 1e3).toFixed(0)}k`;
  return `₹${n.toFixed(0)}`;
}

function Tile({ title, value, sub, icon, color, to }: { title: string; value: ReactNode; sub?: ReactNode; icon: ReactNode; color: string; to: string }) {
  const body = <>
    <div className="kpi-icon">{icon}</div>
    <div className="kpi-value">{value}</div>
    <div className="kpi-title">{title}</div>
    {sub && <div className="kpi-sub">{sub}</div>}
  </>;
  // in-page targets are plain anchors so the browser scrolls to them
  return to.startsWith('#')
    ? <a href={to} className="kpi-tile" style={{ background: color }}>{body}</a>
    : <Link to={to} className="kpi-tile" style={{ background: color }}>{body}</Link>;
}

const axis = { tick: { fill: INK, fontSize: 12 }, axisLine: false, tickLine: false } as const;
const tooltipStyle = { contentStyle: { borderRadius: 8, border: '1px solid #e5e5e5', fontSize: 13 }, cursor: { fill: 'rgba(0,0,0,0.04)' } };

export function DashboardPage() {
  const [days, setDays] = useState(30);
  const { data } = useGet(`/dashboard?days=${days}`);
  if (!data) return null;
  const m = data.maintenance ?? {};
  const statusCount = (s: string) => data.by_status.find((x: any) => x.status === s)?.count ?? 0;
  const active = data.by_status.filter((s: any) => s.status !== 'disposed' && s.count > 0)
    .map((s: any) => ({ name: STATUS[s.status]?.label ?? s.status, status: s.status, value: s.count }));
  const totalActive = active.reduce((n: number, s: any) => n + s.value, 0);
  const months = (data.monthly ?? []).map((r: any) => ({
    month: dayjs(`${r.month}-01`).format('MMM YY'), Labour: Number(r.labour), Parts: Number(r.parts), Vendor: Number(r.vendor),
    Raised: r.raised, Finished: r.finished,
  }));
  const cost12 = months.reduce((n: number, r: any) => n + r.Labour + r.Parts + r.Vendor, 0);
  const cats = data.by_category.filter((c: any) => Number(c.cost) > 0).map((c: any) => ({ id: c.id, name: c.name, value: Number(c.cost), count: c.count }));
  const types = (data.wo_by_type ?? []).map((t: any) => ({ name: WO_TYPE[t.type] ?? t.type, value: t.count }));

  return (
    <>
      <div className="page-head"><h2>Dashboard</h2></div>
      <Row gutter={[16, 16]}>
        {[
          { title: 'Active assets', value: data.totals.count, icon: <AppstoreOutlined />, color: '#1F2A6B', to: '/assets' },
          { title: 'Total asset value (cost)', value: inr(data.totals.cost), sub: data.totals.net_book_value !== undefined ? `Net book value ${inr(data.totals.net_book_value)}` : money(data.totals.cost), icon: <WalletOutlined />, color: '#2E3D8F', to: data.totals.net_book_value !== undefined ? '/finance-reports?tab=register' : '/assets?sort=cost&order=desc' },
          { title: 'Under maintenance', value: statusCount('under_maintenance'), sub: `${statusCount('in_use')} in use · ${statusCount('available')} available`, icon: <ToolOutlined />, color: '#B35A0F', to: '/assets?status=under_maintenance' },
          { title: `Due or expiring in ${days} days`, value: data.expiring.length, icon: <ClockCircleOutlined />, color: '#8A6200', to: '#due' },
          { title: 'Requests to review', value: m.requested ?? 0, icon: <InboxOutlined />, color: '#B8324B', to: '/work-orders?status=requested' },
          { title: 'Open work orders', value: m.open ?? 0, sub: `${m.in_progress ?? 0} in progress · ${m.mine ?? 0} mine`, icon: <FileDoneOutlined />, color: '#0B6E70', to: '/work-orders' },
          { title: 'Overdue work orders', value: m.overdue ?? 0, icon: <WarningOutlined />, color: '#A82C44', to: '/work-orders?overdue=true' },
          { title: 'Maintenance cost, 12 months', value: inr(cost12), sub: `${m.completed_30d ?? 0} jobs finished in 30 days`, icon: <LineChartOutlined />, color: '#0A6466', to: '/work-orders?status=completed,closed' },
        ].map((t) => <Col key={t.title} xs={12} md={8} xl={6}><Tile {...t} /></Col>)}

        {data.fleet && (
          <Col xs={24}>
            <Card title="Fleet now" extra={<Link to="/fleet">Live map</Link>}>
              <Row gutter={16}>
                <Col xs={24} lg={16}>
                  <BaseMap height={260}>
                    {data.fleet.positions.map((a: any) => <AssetDot key={a.asset_id} a={a} />)}
                    <FitTo points={data.fleet.positions.map((a: any) => [a.lat, a.lng])} maxZoom={12} />
                  </BaseMap>
                </Col>
                <Col xs={24} lg={8}>
                  <StatusLegend counts={data.fleet.counts} />
                  <Link to="/fleet/alerts" className="kpi-tile" style={{ background: data.fleet.open_alerts ? '#A82C44' : '#0B6E70', marginTop: 16, minHeight: 110 }}>
                    <div className="kpi-value" style={{ marginTop: 0 }}>{data.fleet.open_alerts}</div>
                    <div className="kpi-title">Open GPS alerts</div>
                  </Link>
                </Col>
              </Row>
            </Card>
          </Col>
        )}

        <Col xs={24} lg={14}>
          <Card title="Maintenance cost by month" extra={<span className="muted">last 12 months</span>}>
            <div role="img" aria-label="Stacked columns of labour, parts and vendor cost of finished work orders for each of the last 12 months">
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={months} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="month" {...axis} />
                  <YAxis {...axis} width={56} tickFormatter={inr} />
                  <Tooltip {...tooltipStyle} formatter={(v) => money(v)} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 13, color: INK }} />
                  <Bar dataKey="Labour" stackId="c" fill={SERIES[0]} stroke="#fff" strokeWidth={1} maxBarSize={36} />
                  <Bar dataKey="Parts" stackId="c" fill={SERIES[1]} stroke="#fff" strokeWidth={1} maxBarSize={36} />
                  <Bar dataKey="Vendor" stackId="c" fill={SERIES[2]} stroke="#fff" strokeWidth={1} maxBarSize={36} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="Assets by status" extra={<Link to="/assets">All assets</Link>}>
            <div style={{ position: 'relative' }} role="img" aria-label={`Assets by status: ${active.map((s: any) => `${s.name} ${s.value}`).join(', ')}`}>
              <ResponsiveContainer width="100%" height={230}>
                <PieChart>
                  <Tooltip {...tooltipStyle} formatter={(v, n) => [`${v} (${Math.round((Number(v) / (totalActive || 1)) * 100)}%)`, n]} />
                  <Pie data={active} dataKey="value" nameKey="name" innerRadius={68} outerRadius={104} paddingAngle={2} stroke="#fff" strokeWidth={2}>
                    {active.map((s: any) => <Cell key={s.status} fill={STATUS_COLOR[s.status] ?? SERIES[3]} />)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="donut-center"><div className="donut-total">{totalActive}</div><div className="muted">assets</div></div>
            </div>
            <div className="chart-legend">
              {active.map((s: any) => (
                <Link key={s.status} to={`/assets?status=${s.status}`}>
                  <span className="dot" style={{ background: STATUS_COLOR[s.status] ?? SERIES[3] }} />{s.name} <b>{s.value}</b>
                  <span className="muted"> · {Math.round((s.value / (totalActive || 1)) * 100)}%</span>
                </Link>
              ))}
            </div>
          </Card>
        </Col>

        <Col xs={24} lg={14}>
          <Card title="Work orders raised and finished" extra={<Link to="/work-orders?all=1">All work orders</Link>}>
            <div role="img" aria-label="Columns of work orders raised and work orders finished per month, last 12 months">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={months} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="month" {...axis} />
                  <YAxis {...axis} width={36} allowDecimals={false} />
                  <Tooltip {...tooltipStyle} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 13, color: INK }} />
                  <Bar dataKey="Raised" fill={SERIES[0]} radius={[4, 4, 0, 0]} maxBarSize={16} />
                  <Bar dataKey="Finished" fill={SERIES[2]} radius={[4, 4, 0, 0]} maxBarSize={16} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="Work orders by type" extra={<span className="muted">last 12 months</span>}>
            {types.length === 0 ? <div className="muted" style={{ height: 260, display: 'grid', placeItems: 'center' }}>No work orders yet</div> : (
              <div role="img" aria-label={`Work orders by type: ${types.map((t: any) => `${t.name} ${t.value}`).join(', ')}`}>
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={types} layout="vertical" margin={{ top: 4, right: 32, left: 8, bottom: 0 }}>
                    <CartesianGrid horizontal={false} stroke={GRID} />
                    <XAxis type="number" {...axis} allowDecimals={false} />
                    <YAxis type="category" dataKey="name" {...axis} width={90} />
                    <Tooltip {...tooltipStyle} formatter={(v) => [v, 'Work orders']} />
                    <Bar dataKey="value" fill={SERIES[2]} radius={[0, 4, 4, 0]} maxBarSize={26}
                      label={{ position: 'right', fill: INK, fontSize: 12 }} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={14}>
          <Card title="Asset value by category">
            <div role="img" aria-label={`Asset value by category: ${cats.map((c: any) => `${c.name} ${money(c.value)}`).join(', ')}`}>
              <ResponsiveContainer width="100%" height={Math.max(220, cats.length * 34)}>
                <BarChart data={cats} layout="vertical" margin={{ top: 4, right: 56, left: 8, bottom: 0 }}>
                  <CartesianGrid horizontal={false} stroke={GRID} />
                  <XAxis type="number" {...axis} tickFormatter={inr} />
                  <YAxis type="category" dataKey="name" {...axis} width={140} />
                  <Tooltip {...tooltipStyle} formatter={(v, _n, e: any) => [`${money(v)} · ${e.payload.count} assets`, 'Value']} />
                  <Bar dataKey="value" fill={SERIES[0]} radius={[0, 4, 4, 0]} maxBarSize={22}
                    label={{ position: 'right', fill: INK, fontSize: 12, formatter: (v: any) => inr(v) }} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="Top locations">
            <List size="small" dataSource={data.by_location} renderItem={(l: any) => (
              <List.Item extra={<Tag color="blue">{l.count}</Tag>}><Link to={`/assets?location_id=${l.id}`}>{l.name}</Link></List.Item>
            )} />
          </Card>
        </Col>

        <Col xs={24} lg={14} id="due">
          <Card title="Due or expiring" extra={<Segmented size="small" value={days} onChange={(v) => setDays(v as number)}
            options={[{ label: '30 d', value: 30 }, { label: '60 d', value: 60 }, { label: '90 d', value: 90 }]} />}>
            <Table size="small" rowKey={(r: any) => `${r.asset_id}-${r.what}`} dataSource={data.expiring} pagination={{ pageSize: 8 }}
              columns={[
                { title: 'Due', dataIndex: 'due', width: 150, render: (d: string) => {
                  const n = dayjs(d).diff(dayjs().startOf('day'), 'day');
                  return <span>{dayjs(d).format('DD MMM YYYY')} <Tag color={n < 0 ? 'red' : n <= 7 ? 'orange' : 'gold'}>{n < 0 ? `${-n} d overdue` : `${n} d`}</Tag></span>;
                } },
                { title: 'What', dataIndex: 'what' },
                { title: 'Asset', render: (r: any) => <Link to={`/assets/${r.asset_id}`}>{r.asset_no} · {r.name}</Link> },
              ]} />
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="Recent activity">
            <List size="small" dataSource={data.recent} renderItem={(e: any) => (
              <List.Item>
                <div>
                  <Link to={`/assets/${e.asset_id}`}>{e.asset_no}</Link> {EVENT_LABEL[e.event_type] ?? e.event_type}
                  <div><Typography.Text type="secondary" style={{ fontSize: 12 }}>{e.name} · {e.actor_name ?? 'system'} · {dayjs(e.at).format('DD MMM YYYY HH:mm')}</Typography.Text></div>
                </div>
              </List.Item>
            )} />
          </Card>
        </Col>
      </Row>
    </>
  );
}
