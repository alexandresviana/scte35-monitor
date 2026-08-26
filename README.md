# SCTE-35 Monitor

Monitor web em tempo real para detecção de marcadores SCTE-35 em streams **HLS (.m3u8)** e **DASH (.mpd)**.

## Formatos suportados

- **HLS:** `#EXT-X-CUE-OUT/IN`, `#EXT-X-DATERANGE`, `#EXT-X-SCTE35`, `#EXT-OATCLS-SCTE35`
- **DASH:** `EventStream` SCTE-35 (`urn:scte:scte35:*`), `Signal/Binary`, SegmentTimeline

## Cloudflare Pages

| Campo | Valor |
|---|---|
| Build command | `npm run build` |
| Build output directory | `dist` |
| Root directory | `/` |

O build gera automaticamente `dist/_worker.js` (proxy CORS em `/proxy`).

## Desenvolvimento local

```bash
npm install
npm run dev
```
