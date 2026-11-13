import { useEffect, useState } from 'react';
import { Button, Space, Typography } from 'antd';
import QRCode from 'qrcode';
import { get } from '../api';
import { LogoMark } from '../components/Logo';

/** Printable sheet of asset labels: QR code, asset number, name and RFID EPC. */
export function LabelsPage() {
  const ids = new URLSearchParams(window.location.search).get('ids')?.split(',').filter(Boolean) ?? [];
  const [labels, setLabels] = useState<any[]>([]);
  useEffect(() => {
    Promise.all(ids.map(async (id) => {
      const a = await get(`/assets/${id}`);
      return { ...a, qr: await QRCode.toDataURL(a.qr_code, { margin: 1, width: 200 }) };
    })).then(setLabels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div style={{ padding: 16 }}>
      <Space className="no-print" style={{ marginBottom: 16 }}>
        <Button type="primary" onClick={() => window.print()}>Print</Button>
        <Typography.Text type="secondary">{labels.length} labels. For RFID, encode the EPC shown on each label onto the tag with your RFID printer.</Typography.Text>
      </Space>
      <div className="labels">
        {labels.map((a) => (
          <div className="label-card" key={a.id}>
            <img src={a.qr} alt={a.qr_code} />
            <div>
              <div className="label-brand"><LogoMark size={14} />Parisampat</div>
              <div className="no">{a.asset_no}</div>
              <div>{a.name}</div>
              <div className="muted" style={{ fontSize: 11 }}>{a.category_name}</div>
              <div className="epc">EPC {a.rfid_epc}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
