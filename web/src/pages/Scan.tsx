import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Input, Space, Typography } from 'antd';
import { CameraOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { errorText, get } from '../api';

/**
 * Find an asset by its tag. Works with USB / Bluetooth barcode and RFID readers that type the code
 * followed by Enter, and with the device camera where the browser supports BarcodeDetector.
 */
export function ScanPage() {
  const nav = useNavigate();
  const [err, setErr] = useState('');
  const [camera, setCamera] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const supported = 'BarcodeDetector' in window;

  const lookup = async (code: string) => {
    if (!code.trim()) return;
    setErr('');
    try { const r = await get(`/assets/lookup/${encodeURIComponent(code.trim())}`); nav(`/assets/${r.id}`); } catch (e) { setErr(errorText(e)); }
  };

  useEffect(() => {
    if (!camera) return;
    let stop = false;
    let stream: MediaStream | undefined;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.current!.srcObject = stream;
        await video.current!.play();
        const detector = new (window as any).BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39'] });
        while (!stop) {
          const codes = await detector.detect(video.current);
          if (codes.length) { stop = true; lookup(codes[0].rawValue); break; }
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch (e) { setErr(errorText(e)); setCamera(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera]);

  return (
    <>
      <div className="page-head"><h2>Scan tag</h2></div>
      <Card style={{ maxWidth: 560 }}>
        <Typography.Paragraph type="secondary">Scan a QR code or RFID tag with a reader, or type an asset number, then press Enter.</Typography.Paragraph>
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Input.Search autoFocus size="large" placeholder="QR code, asset number or RFID EPC" enterButton="Find" onSearch={lookup} />
          {supported && <Button icon={<CameraOutlined />} onClick={() => setCamera((c) => !c)}>{camera ? 'Stop camera' : 'Use camera'}</Button>}
          {camera && <video ref={video} style={{ width: '100%', borderRadius: 8 }} muted playsInline />}
          {err && <Alert type="error" title={err} />}
        </Space>
      </Card>
    </>
  );
}
