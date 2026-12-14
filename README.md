# TableTap

QR table ordering. Customers scan a table QR in their normal phone camera, order, track, call a waiter, pay and review. No app, no install.
Staff use the same site: Kitchen display, Owner dashboard and Table QRs (all behind a PIN).

## Run on your computer
    STAFF_PIN=4821 node server.js        (Windows PowerShell:  $env:STAFF_PIN=4821; node server.js)
Open http://localhost:3000/#table-1 (guest) and http://localhost:3000/#kitchen (staff).
No packages to install. Needs Node 18 or newer.

## Put it online (so customers can scan it)
Customers need a public https address. Any host that runs Node works (Render, Railway, Fly.io, a VPS).
Example with Render: push this folder to GitHub, create a "Web Service", build command empty, start command `node server.js`,
and add environment variables:
- STAFF_PIN   a PIN only your staff know (required, do not keep 1234)
- DATA_DIR    a folder on a persistent disk (otherwise orders and menu edits are lost on every restart)

## Print the QR codes
1. Open https://YOUR-SITE/#qr on the live site and enter the staff PIN.
2. Each card is one table. The QR contains the live address, e.g. https://YOUR-SITE/#table-5.
3. Set restaurant name, Wi-Fi, table count and Google review link under Owner > Restaurant settings.
   Generate the QR codes AFTER the site is live, and again if the address changes.

## Notes
- Paying: the guest picks Online, Cash or Counter. Staff confirm under Owner > Payments waiting. There is no payment gateway.
- Live updates use server-sent events; guests only ever receive their own table's data.
