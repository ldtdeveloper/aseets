import { useMemo, useState } from 'react';
import { Card, Col, DatePicker, Empty, Row, Select, Slider, Space, Statistic, Table, Tag, Typography } from 'antd';
import { CircleMarker, Polyline, Tooltip } from 'react-leaflet';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useGet } from '../hooks';
import { BaseMap, FitTo, FLEET_STATUS } from '../components/FleetMap';

const ALERT_LABEL: Record<string, string> = {
  overspeed: 'Overspeed', idling: 'Idling', geofence_enter: 'Entered geofence', geofence_exit: 'Left geofence',
  out_of_hours: 'Out of hours', offline: 'Offline', tamper: 'Tamper',
};
export { ALERT_LABEL };

/** One asset's route for a day: trips, stops and alerts, with a time slider to replay it. */
export function FleetHistoryPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const live = useGet<any>('/telematics/live').data;
  const date = params.get('date');
  const { data, loading } = useGet<any>(id ? `/telematics/assets/${id}/track${date ? `?date=${date}` : ''}` : null);
  const [at, setAt] = useState<number | null>(null);
  const points = data?.points ?? [];
  const line = useMemo(() => points.map((p: any) => [p.lat, p.lng] as [number, number]), [points]);
  const idx = at === null ? points.length - 1 : at;
  const cur = points[idx];

  return (
    <>
      <div className="page-head">
        <h2>Trip history</h2>
        <Space wrap>
          <Select showSearch={{ optionFilterProp: 'label' }} placeholder="Choose an asset" style={{ width: 280 }} value={id}
            onChange={(v) => { setAt(null); nav(`/fleet/history/${v}${date ? `?date=${date}` : ''}`); }}
            options={live?.assets.map((a: any) => ({ value: a.asset_id, label: `${a.asset_no} · ${a.name}` }))} />
          <DatePicker value={data ? dayjs(data.date) : date ? dayjs(date) : dayjs()} format="DD MMM YYYY" allowClear={false} disabled={!id}
            disabledDate={(d) => d.isAfter(dayjs(), 'day')}
            cellRender={(d, info) => (info.type === 'date' && data?.days_with_data.includes((d as dayjs.Dayjs).format('YYYY-MM-DD'))
              ? <div className="ant-picker-cell-inner" style={{ fontWeight: 700, color: '#1F2A6B' }}>{(d as dayjs.Dayjs).date()}</div> : info.originNode)}
            onChange={(d) => { setAt(null); if (d) setParams({ date: d.format('YYYY-MM-DD') }); }} />
        </Space>
      </div>
      {!id ? <Card><Empty description="Choose an asset" /></Card> : data && (
        <Row gutter={16}>
          <Col xs={24} xl={16}>
            <Card size="small" styles={{ body: { padding: 8 } }} loading={loading}>
              <BaseMap height={520}>
                {line.length > 1 && <Polyline positions={line} pathOptions={{ color: '#4356B8', weight: 3, opacity: 0.85 }} />}
                {data.trips.map((t: any, i: number) => (
                  <CircleMarker key={`s${i}`} center={t.from} radius={5} pathOptions={{ color: '#fff', weight: 2, fillColor: '#00999B', fillOpacity: 1 }}>
                    <Tooltip>Trip {i + 1} start {dayjs(t.start).format('HH:mm')}</Tooltip>
                  </CircleMarker>
                ))}
                {data.alerts.filter((x: any) => x.lat).map((x: any) => (
                  <CircleMarker key={`a${x.id}`} center={[x.lat, x.lng]} radius={6} pathOptions={{ color: '#fff', weight: 2, fillColor: '#D9455F', fillOpacity: 1 }}>
                    <Tooltip>{dayjs(x.ts).format('HH:mm')} {x.message}</Tooltip>
                  </CircleMarker>
                ))}
                {cur && (
                  <CircleMarker center={[cur.lat, cur.lng]} radius={9} pathOptions={{ color: '#fff', weight: 3, fillColor: cur.speed_kmh > 3 ? FLEET_STATUS.moving.color : cur.ignition ? FLEET_STATUS.idle.color : FLEET_STATUS.stopped.color, fillOpacity: 1 }}>
                    <Tooltip permanent direction="top" offset={[0, -10]}>{dayjs(cur.ts).format('HH:mm')} · {Math.round(cur.speed_kmh)} km/h</Tooltip>
                  </CircleMarker>
                )}
                <FitTo points={line} />
              </BaseMap>
              {points.length > 1 ? (
                <div style={{ padding: '8px 12px 0' }}>
                  <Slider min={0} max={points.length - 1} value={idx} onChange={setAt}
                    tooltip={{ formatter: (v) => (v !== undefined && points[v] ? dayjs(points[v].ts).format('HH:mm') : '') }} />
                </div>
              ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No GPS data for this day" />}
            </Card>
          </Col>
          <Col xs={24} xl={8}>
            <Row gutter={[12, 12]}>
              <Col span={12}><Card size="small"><Statistic title="Distance" value={data.summary.distance_km} suffix="km" /></Card></Col>
              <Col span={12}><Card size="small"><Statistic title="Engine on" value={data.summary.engine_hours} suffix="h" /></Card></Col>
              <Col span={12}><Card size="small"><Statistic title="Idling" value={data.summary.idle_hours} suffix="h" /></Card></Col>
              <Col span={12}><Card size="small"><Statistic title="Top speed" value={Math.round(data.summary.max_speed)} suffix="km/h" /></Card></Col>
            </Row>
            <Card size="small" title={`Trips (${data.trips.length})`} style={{ marginTop: 12 }}>
              <Table size="small" rowKey="start" dataSource={data.trips} pagination={false} columns={[
                { title: 'Start', dataIndex: 'start', render: (d) => dayjs(d).format('HH:mm') },
                { title: 'End', dataIndex: 'end', render: (d) => dayjs(d).format('HH:mm') },
                { title: 'Min', dataIndex: 'minutes', align: 'right' },
                { title: 'km', dataIndex: 'distance_km', align: 'right' },
                { title: 'Max', dataIndex: 'max_speed', align: 'right', render: (v) => Math.round(v) },
              ]} />
            </Card>
            {data.alerts.length > 0 && (
              <Card size="small" title={`Alerts (${data.alerts.length})`} style={{ marginTop: 12 }}>
                {data.alerts.map((x: any) => (
                  <div key={x.id} style={{ marginBottom: 6 }}>
                    <Tag color={x.severity === 'critical' ? 'red' : x.severity === 'info' ? 'blue' : 'orange'}>{ALERT_LABEL[x.type]}</Tag>
                    <Typography.Text type="secondary">{dayjs(x.ts).format('HH:mm')}</Typography.Text> {x.message}
                  </div>
                ))}
              </Card>
            )}
          </Col>
        </Row>
      )}
    </>
  );
}
