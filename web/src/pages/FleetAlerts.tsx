import { useEffect, useState } from 'react';
import { App, Button, Card, DatePicker, Progress, Segmented, Select, Space, Table, Tag, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import dayjs from 'dayjs';
import { useGet } from '../hooks';
import { download, errorText, post } from '../api';
import { ALERT_LABEL } from './FleetHistory';

const SEVERITY: Record<string, string> = { critical: 'red', warning: 'orange', info: 'blue' };

/** GPS alerts: overspeed, idling, geofence, out of hours, offline, tamper. */
export function FleetAlertsPage() {
  const { message } = App.useApp();
  const [status, setStatus] = useState('open');
  const [type, setType] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);
  const { data, loading, reload } = useGet<any>(`/telematics/alerts?status=${status}&page=${page}&page_size=50${type ? `&type=${type}` : ''}`);
  useEffect(() => { const t = setInterval(reload, 30000); return () => clearInterval(t); }, [reload]);
  const ack = async (body: object) => {
    try { const r = await post('/telematics/alerts/acknowledge', body); message.success(`${r.acknowledged} acknowledged`); setSelected([]); reload(); }
    catch (e) { message.error(errorText(e)); }
  };
  return (
    <>
      <div className="page-head">
        <h2>GPS alerts</h2>
        <Space wrap>
          {selected.length > 0 && <Button onClick={() => ack({ ids: selected })}>Acknowledge {selected.length}</Button>}
          {status === 'open' && (data?.total ?? 0) > 0 && <Button onClick={() => ack({ all: true })}>Acknowledge all</Button>}
        </Space>
      </div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Segmented value={status} onChange={(v) => { setStatus(v as string); setPage(1); }} options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />
          <Select allowClear placeholder="Type" style={{ width: 190 }} value={type} onChange={(v) => { setType(v); setPage(1); }}
            options={Object.entries(ALERT_LABEL).map(([value, label]) => ({ value, label }))} />
        </Space>
      </Card>
      <Table rowKey="id" loading={loading} dataSource={data?.rows} size="middle"
        rowSelection={status === 'open' ? { selectedRowKeys: selected, onChange: (k) => setSelected(k as number[]) } : undefined}
        pagination={{ current: page, pageSize: 50, total: data?.total, onChange: setPage, showTotal: (t) => `${t} alerts` }}
        columns={[
          { title: 'When', dataIndex: 'ts', width: 150, render: (d) => dayjs(d).format('DD MMM HH:mm') },
          { title: 'Type', dataIndex: 'type', render: (t, r: any) => <Tag color={SEVERITY[r.severity]}>{ALERT_LABEL[t] ?? t}</Tag> },
          { title: 'Asset', render: (r: any) => (r.asset_id ? <Link to={`/assets/${r.asset_id}`}>{r.asset_no}</Link> : '-') },
          { title: 'What happened', dataIndex: 'message' },
          { title: '', render: (r: any) => (r.asset_id ? <Link to={`/fleet/history/${r.asset_id}?date=${dayjs(r.ts).format('YYYY-MM-DD')}`}>On the map</Link> : null) },
          { title: 'Acknowledged', render: (r: any) => (r.acknowledged_at ? <Typography.Text type="secondary">{r.acknowledged_by_name} · {dayjs(r.acknowledged_at).format('DD MMM HH:mm')}</Typography.Text>
            : <Button size="small" onClick={() => ack({ ids: [r.id] })}>Acknowledge</Button>) },
        ]} />
    </>
  );
}

/** Engine hours, moving vs idling, distance and utilisation against working hours, per tracked asset. */
export function FleetUtilisationPage() {
  const { message } = App.useApp();
  const [range, setRange] = useState<[dayjs.Dayjs, dayjs.Dayjs]>([dayjs().subtract(6, 'day'), dayjs()]);
  const qs = `from=${range[0].format('YYYY-MM-DD')}&to=${range[1].format('YYYY-MM-DD')}`;
  const { data, loading } = useGet<any>(`/telematics/utilisation?${qs}`);
  return (
    <>
      <div className="page-head">
        <div>
          <h2>Utilisation</h2>
          {data && <Typography.Text type="secondary">Available: {data.work_days} working days × {data.work_hours} = {Math.round(data.available_hours)} hours</Typography.Text>}
        </div>
        <Space wrap>
          <DatePicker.RangePicker value={range} format="DD MMM YYYY" allowClear={false} disabledDate={(d) => d.isAfter(dayjs(), 'day')}
            onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])} />
          <Button icon={<DownloadOutlined />} onClick={() => download(`/telematics/utilisation?${qs}&format=csv`, 'utilisation.csv').catch((e) => message.error(errorText(e)))}>Export CSV</Button>
        </Space>
      </div>
      <Table rowKey="asset_id" loading={loading} dataSource={data?.rows} pagination={false} columns={[
        { title: 'Asset', render: (r: any) => <><Link to={`/fleet/history/${r.asset_id}`}>{r.asset_no}</Link><div className="muted" style={{ fontSize: 12 }}>{r.name}</div></> },
        { title: 'Category', dataIndex: 'category', responsive: ['lg'] },
        { title: 'Utilisation', dataIndex: 'utilisation_percent', width: 200, sorter: (a: any, b: any) => a.utilisation_percent - b.utilisation_percent,
          render: (v) => <Progress percent={Math.min(v, 100)} format={() => `${v}%`} size="small" status="normal" strokeColor={v < 30 ? '#D49B00' : '#4356B8'} /> },
        { title: 'Engine hours', dataIndex: 'engine_hours', align: 'right', sorter: (a: any, b: any) => a.engine_hours - b.engine_hours },
        { title: 'Moving', dataIndex: 'moving_hours', align: 'right' },
        { title: 'Idling', render: (r: any) => <>{r.idle_hours} h <Typography.Text type={r.idle_percent > 30 ? 'warning' : 'secondary'}>({r.idle_percent}%)</Typography.Text></>, align: 'right' },
        { title: 'Distance', dataIndex: 'distance_km', align: 'right', render: (v) => `${v.toLocaleString('en-IN')} km`, sorter: (a: any, b: any) => a.distance_km - b.distance_km },
        { title: 'Days used', dataIndex: 'days_used', align: 'right' },
        { title: 'Top speed', dataIndex: 'max_speed', align: 'right', render: (v) => `${Math.round(v)} km/h` },
      ]} />
    </>
  );
}
