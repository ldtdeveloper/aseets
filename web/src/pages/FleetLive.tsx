import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, Col, Empty, Input, List, Row, Segmented, Space, Switch, Tag, Typography } from 'antd';
import { Link, useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { useGet } from '../hooks';
import { AssetDot, BaseMap, FitTo, FLEET_STATUS, GeofenceShape, StatusLegend } from '../components/FleetMap';

dayjs.extend(relativeTime);

/** Where every tracked asset is now. Refreshes every 15 seconds. */
export function FleetLivePage() {
  const nav = useNavigate();
  const { data, reload } = useGet<any>('/telematics/live');
  const fences = useGet<any[]>('/telematics/geofences').data;
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [showFences, setShowFences] = useState(true);
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);

  const assets = useMemo(() => (data?.assets ?? []).filter((a: any) => (status === 'all' || a.status === status)
    && (!q || `${a.asset_no} ${a.name} ${a.category_name}`.toLowerCase().includes(q.toLowerCase()))), [data, status, q]);
  const fit = useMemo(() => assets.map((a: any) => [a.lat, a.lng] as [number, number]), [assets.length, status, q]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  const sel = assets.find((a: any) => a.asset_id === selected);

  return (
    <>
      <div className="page-head">
        <div>
          <h2>Live map</h2>
          <Typography.Text type="secondary">{data.assets.length} tracked assets · refreshes every 15 seconds{data.settings.simulator_enabled ? ' · simulated GPS' : ''}</Typography.Text>
        </div>
        <Space wrap>
          <Link to="/fleet/alerts"><Badge count={data.open_alerts} overflowCount={99}><Button>Alerts</Button></Badge></Link>
          <Link to="/fleet/geofences"><Button>Geofences</Button></Link>
        </Space>
      </div>
      {data.assets.length === 0 ? (
        <Card><Empty description={<>No asset is reporting GPS yet. Link a tracker or add simulated trackers in <Link to="/settings/telematics">GPS settings</Link>.</>} /></Card>
      ) : (
        <Row gutter={16}>
          <Col xs={24} xl={17}>
            <Card size="small" styles={{ body: { padding: 8 } }}>
              <BaseMap height="calc(100vh - 230px)">
                {showFences && fences?.filter((g) => g.active).map((g) => <GeofenceShape key={g.id} g={g} />)}
                {assets.map((a: any) => (
                  <AssetDot key={a.asset_id} a={a} selected={a.asset_id === selected} onClick={() => setSelected(a.asset_id)} popup={<AssetPopup a={a} />} />
                ))}
                <FitTo points={fit} />
              </BaseMap>
              <Space style={{ marginTop: 8, width: '100%', justifyContent: 'space-between' }} wrap>
                <StatusLegend counts={data.counts} />
                <Space><Switch size="small" checked={showFences} onChange={setShowFences} /> Geofences</Space>
              </Space>
            </Card>
          </Col>
          <Col xs={24} xl={7}>
            <Card size="small" title="Assets" styles={{ body: { padding: 0 } }} extra={<Input.Search allowClear size="small" placeholder="Search" onChange={(e) => setQ(e.target.value)} style={{ width: 140 }} />}>
              <div style={{ padding: '8px 12px' }}>
                <Segmented size="small" value={status} onChange={(v) => setStatus(v as string)} options={[
                  { value: 'all', label: `All ${data.assets.length}` }, ...Object.entries(FLEET_STATUS).map(([value, s]) => ({ value, label: `${s.label} ${data.counts[value] ?? 0}` }))]} />
              </div>
              <List size="small" dataSource={assets} style={{ maxHeight: 'calc(100vh - 300px)', overflow: 'auto' }} renderItem={(a: any) => (
                <List.Item onClick={() => setSelected(a.asset_id)} style={{ cursor: 'pointer', background: a.asset_id === selected ? '#f0f5ff' : undefined, padding: '8px 12px' }}
                  extra={<Button size="small" type="link" onClick={(e) => { e.stopPropagation(); nav(`/fleet/history/${a.asset_id}`); }}>History</Button>}>
                  <div>
                    <Space size={6}><span className="dot" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: FLEET_STATUS[a.status].color }} />
                      <b>{a.asset_no}</b>{a.open_alerts > 0 && <Tag color="red">{a.open_alerts}</Tag>}</Space>
                    <div style={{ fontSize: 12 }}>{a.name}</div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {FLEET_STATUS[a.status].label}{a.status === 'moving' ? ` ${Math.round(a.speed_kmh)} km/h` : ''} · {dayjs(a.ts).fromNow()}
                      {a.inside_names?.length ? ` · ${a.inside_names.join(', ')}` : ''}
                    </Typography.Text>
                  </div>
                </List.Item>
              )} />
            </Card>
            {sel && <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>Selected: {sel.asset_no}</Typography.Paragraph>}
          </Col>
        </Row>
      )}
    </>
  );
}

function AssetPopup({ a }: { a: any }) {
  return (
    <div style={{ minWidth: 200 }}>
      <b><Link to={`/assets/${a.asset_id}`}>{a.asset_no}</Link></b> {a.name}
      <div style={{ color: FLEET_STATUS[a.status].color, fontWeight: 600 }}>{FLEET_STATUS[a.status].label}{a.status === 'moving' ? ` · ${Math.round(a.speed_kmh)} km/h` : ''}</div>
      <div>Last report {dayjs(a.ts).format('DD MMM HH:mm')}</div>
      {a.odometer_km ? <div>Odometer {Math.round(a.odometer_km).toLocaleString('en-IN')} km</div> : null}
      {a.engine_hours ? <div>Engine {Number(a.engine_hours).toLocaleString('en-IN')} h</div> : null}
      {a.inside_names?.length ? <div>In {a.inside_names.join(', ')}</div> : null}
      {a.custodian_name && <div>With {a.custodian_name}</div>}
      <div style={{ marginTop: 6 }}><Link to={`/fleet/history/${a.asset_id}`}>Trip history ›</Link></div>
    </div>
  );
}
