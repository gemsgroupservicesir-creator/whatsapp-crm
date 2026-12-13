# WhatsApp CRM Multi-Agent QR Bridge (`wa-bridge`)

Persistent Multi-Device WhatsApp Web gateway allowing **each CRM agent** to scan a QR code with their existing WhatsApp (personal or Business) and send/receive chats inside the CRM Inbox.

## Why this runs outside Vercel
Vercel serverless functions cannot keep 24/7 WebSocket connections open to WhatsApp servers. Running this lightweight Node service maintains each agent's WhatsApp Linked Device socket continuously and relays incoming/echo messages to `/api/whatsapp/bridge/webhook`.

## Option 1: Run Immediately on Mac with Cloudflare Tunnel
From the `wa-bridge` directory:
```bash
npm install
npm run tunnel
```
This starts the bridge on port `3001`, opens a `cloudflared` HTTPS tunnel, and automatically configures your CRM workspace's Bridge URL & API key in Supabase. Keep the process running while agents scan QR codes and message leads.

## Option 2: 24/7 Cloud Hosting (Render Blueprint / Railway / Fly.io / VPS)
- **Render (1-Click Blueprint):** Deploy directly from the root [`render.yaml`](../render.yaml) using [Render Blueprint Deploy](https://render.com/deploy?repo=https://github.com/gemsgroupservicesir-creator/whatsapp-crm). It provisions `wacrm-wa-bridge` on Render's `free` plan with `/health` checks and an auto-generated `WA_BRIDGE_API_KEY` *(note: Render Free spins down after 15m idle and has no persistent disk; upgrade to `starter` + `/data/sessions` disk for uninterrupted 24/7 WhatsApp sessions)*.
1. Or deploy this `wa-bridge/` directory manually (using `Dockerfile` or `npm start`).
2. Attach a persistent volume mounted at `/data/sessions` and set env vars:
   - `PORT=3001`
   - `WA_BRIDGE_API_KEY=<strong-random-secret>`
   - `WA_BRIDGE_WEBHOOK_URL=https://whatsapp-crm-beta-seven.vercel.app/api/whatsapp/bridge/webhook`
   - `SESSIONS_DIR=/data/sessions`
3. In the CRM, go to **Settings → WhatsApp → Multi-Agent QR Bridge**, paste your cloud Bridge URL and API Key, and click **Save & Test Bridge**.
4. Each agent can then open **Inbox → Scan My WhatsApp (QR)** (or **Settings → Your Profile**) to link their WhatsApp phone.
