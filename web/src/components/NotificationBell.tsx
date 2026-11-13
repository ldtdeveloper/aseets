import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Empty, List, Popover, Space, Typography } from 'antd';
import { BellOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { get, post } from '../api';

dayjs.extend(relativeTime);

export const SEVERITY_COLOR: Record<string, string> = { critical: '#D9455F', warning: '#D49B00', info: '#4356B8' };
const POPUPS = 'ps_browser_popups';
export const browserPopups = {
  get: () => { try { return localStorage.getItem(POPUPS) === '1'; } catch { return false; } },
  set: (on: boolean) => { try { localStorage.setItem(POPUPS, on ? '1' : '0'); } catch { /* private mode */ } },
};

/** Header bell: unread count, the latest notifications, and (if switched on) a browser pop-up for new ones. */
export function NotificationBell() {
  const nav = useNavigate();
  const [data, setData] = useState<{ unread: number; latest: any[] }>({ unread: 0, latest: [] });
  const [open, setOpen] = useState(false);
  const seen = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await get('/notifications/summary');
      setData(d);
      const newest = Math.max(0, ...d.latest.map((n: any) => Number(n.id)));
      // pop up only what arrived since the last look, not everything on first load
      if (seen.current !== null && browserPopups.get() && 'Notification' in window && Notification.permission === 'granted') {
        for (const n of d.latest.filter((x: any) => Number(x.id) > seen.current! && !x.read_at).slice(0, 3)) {
          const p = new Notification(n.title, { body: n.body ?? undefined, icon: '/parisampat-mark.svg', tag: `ps-${n.id}` });
          p.onclick = () => { window.focus(); if (n.link) nav(n.link); p.close(); };
        }
      }
      seen.current = Math.max(seen.current ?? 0, newest);
    } catch { /* signed out or offline: try again later */ }
  }, [nav]);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);

  const openOne = async (n: any) => {
    setOpen(false);
    if (!n.read_at) await post('/notifications/read', { ids: [n.id] }).catch(() => undefined);
    load();
    nav(n.link ?? '/notifications');
  };

  const content = (
    <div style={{ width: 360, maxWidth: 'calc(100vw - 32px)' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4 }}>
        <b>Notifications</b>
        {data.unread > 0 && <Button size="small" type="link" onClick={async () => { await post('/notifications/read', { all: true }); load(); }}>Mark all read</Button>}
      </Space>
      {data.latest.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Nothing yet" /> : (
        <List size="small" dataSource={data.latest} style={{ maxHeight: 420, overflow: 'auto' }} renderItem={(n: any) => (
          <List.Item onClick={() => openOne(n)} style={{ cursor: 'pointer', padding: '8px 4px', background: n.read_at ? undefined : '#F5F7FF', borderRadius: 6 }}>
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', marginTop: 7, flex: 'none', background: n.read_at ? 'transparent' : SEVERITY_COLOR[n.severity] }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: n.read_at ? 400 : 600, lineHeight: 1.35 }}>{n.title}</div>
                {n.body && <Typography.Text type="secondary" style={{ fontSize: 12 }} ellipsis>{n.body}</Typography.Text>}
                <div><Typography.Text type="secondary" style={{ fontSize: 11 }}>{dayjs(n.created_at).fromNow()}</Typography.Text></div>
              </div>
            </div>
          </List.Item>
        )} />
      )}
      <Button block type="link" onClick={() => { setOpen(false); nav('/notifications'); }}>See all notifications</Button>
    </div>
  );

  return (
    <Popover content={content} trigger="click" open={open} onOpenChange={(o) => { setOpen(o); if (o) load(); }} placement="bottomRight" arrow={false}>
      <Badge count={data.unread} overflowCount={99} size="small" offset={[-4, 6]} color="#D9455F">
        <Button type="text" className="header-bell" aria-label={`Notifications, ${data.unread} unread`} icon={<BellOutlined />} />
      </Badge>
    </Popover>
  );
}
