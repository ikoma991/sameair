# SameAir

Demo: [sameair.vercel.app](https://sameair.vercel.app)

Share text and files between devices on the same network. No accounts, no
install, no links or codes: open the site on two devices and they join the same
space automatically.

Files go directly between browsers over WebRTC while the sender's tab is
open. A file can optionally be kept in private cloud storage for one hour, so it
survives the sender leaving. Text notes last one hour. Anyone on the network can
delete anything — it is built for personal use on a trusted network, not public
Wi-Fi.

## Limits

- 100 MB per file, 5 files at a time
- 50,000 characters per text note, 20 notes at a time
- Text notes and kept files expire after 1 hour

## Tech stack

- Next.js (App Router), React, TypeScript
- Tailwind CSS, shadcn/ui, lucide-react
- Convex for data, realtime sync, and scheduled cleanup
- PeerJS (WebRTC) for direct transfers
- Backblaze B2 for opt-in cloud copies
- Vercel for hosting

## Run locally

```bash
pnpm install && npx convex dev   # then, in a second shell: pnpm dev
```