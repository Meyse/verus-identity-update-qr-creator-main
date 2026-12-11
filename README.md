# Verus Request QR Creator

A web-based tool for generating QR codes and deeplinks for various Verus Mobile wallet requests.

## Overview

This project provides a web UI to create signed requests that can be scanned or clicked by Verus Mobile users. Supported request types include:

- **Identity Update** - Update VerusID identity data
- **Authentication** - Request user authentication/login
- **Invoice** - Generate payment invoices
- **App Encryption** - Create encrypted data requests
- **Data Packet** - Request signed data packets with optional URL downloads
- **User Data** - Request user data

Each request is encoded as a deeplink URI and displayed as a scannable QR code.

## Prerequisites

- A running Verus testnet daemon (verusd) with RPC access
- A VerusID in your wallet to sign requests
- Node.js and pnpm (`corepack enable`; the version is pinned in `package.json`)

Install the dependencies of both tools from the repository root:

```bash
pnpm install
```

## Configuration

Edit `config.js` to configure RPC settings:

```javascript
RPC_HOST: "127.0.0.1",
RPC_PORT: 18843,
RPC_USER: "your-rpc-user",
RPC_PASSWORD: "your-rpc-password",
```

## Usage

Build and start the web server:

```bash
pnpm ui
```

This will start the server (default port 3000; `UI_PORT` changes it, and `UI_HOST=127.0.0.1` makes it
listen on this computer only). Open `http://127.0.0.1:3000` to
access the UI. The switch at the top of the page has two views: **Requests** and **Credential lab**
(see below). The page follows the system's light or dark setting.

### Request kinds

The page has three steps: pick a request kind, fill in the details, get the QR code. Each kind has
a "Start from an example" row and a "Field reference" link.


- **Update Identity** - Configure identity changes and generate update requests
- **Authentication** - Create authentication challenge requests
- **Invoice** - Generate payment invoice QR codes
- **App Encryption** - Create app encryption requests
- **Data Packet** - Build data packet requests with flags for signatures, statements, URL downloads, and data hashes
- **User Data** - Request specific user data
- **Create Attestation** - Sign an attestation and make the data packet request for it

### Common Features

- **Signing Identity** - Select from available VerusIDs in your wallet (signer button at the top right)
- **Redirects** - Configure redirect or POST callback URIs for wallet responses
- **QR Code** - Generated QR codes can be scanned by Verus Mobile
- **Deeplink** - Copy the deeplink URI directly

## How It Works

1. Select a request type tab and fill in the required fields
2. The tool constructs the appropriate request details object
3. The request is wrapped in a `GenericRequest` with optional response URIs
4. The request is signed using the specified signing identity via the Verus daemon
5. The signed request is encoded as a wallet deeplink URI
6. The URI is displayed as a QR code for Verus Mobile to scan

## CLI Mode

For command-line usage (identity update only):

```bash
pnpm build
pnpm main
```

This uses the settings in `config.js` to generate a QR code in the terminal.

## Credential lab

The credential lab makes signed test credentials, passes and data (share) requests for the Valu
Wallet credential flows, as QR codes and deeplinks, checks each output, and shows the wallet's share
response when it arrives. It signs on VRSCTEST only, through the local daemon; it reads the RPC
settings from the daemon's `VRSCTEST.conf` (`VRSCTEST_CONF` sets another path).

It runs inside the QR creator: `pnpm ui` serves it, and the **Credential lab** view on the same page
uses it (`http://127.0.0.1:3000/#lab`). The server loads the lab's own code from `credential-lab/`
(with `tsx`) and serves:

- `/lab/api/...` and `/lab/out/...` for the page. These answer only this computer: the caller must be
  on the loopback, the `Host` header must name the loopback and this port, and a browser request must
  come from this page's own origin. A request that a proxy forwarded (`Forwarded`, `X-Forwarded-*`,
  `X-Real-IP` or `Via` header) is refused too. Open the page at `http://127.0.0.1:<port>` or
  `http://localhost:<port>` to use the lab; from another address the view says why it is not available.
  The view also does not run inside a frame. To host the lab for other people, see "Host the lab".
- `/data/<id>` and `/response/<id>` for the phone: the hosted credential data and the share response.
  These are open.

`PUBLIC_ORIGIN` sets the address in the QR codes (hosted data and response addresses). Without it, it
is `http://127.0.0.1:<port>`. A phone must reach that address; see the phone table in
[credential-lab/README.md](credential-lab/README.md) and use the QR creator's port instead of 8790.

`pnpm --filter credential-lab start` still starts the lab alone (port 8790) for lab development; the
page does not need it.

See [credential-lab/README.md](credential-lab/README.md) for the commands (`make`, `check`, `compat`,
`respond`, `pins`) and how it works with the wallet.

### Host the lab

A hosted tool (for example behind a proxy at `https://example.org/qr-code-generator-app`) can turn the
lab on for every visitor with one switch:

```bash
pnpm install
LAB_PUBLIC=1 \
PUBLIC_ORIGIN=https://example.org/qr-code-generator-app \
BASE_PATH=/qr-code-generator-app \
VRSCTEST_CONF=/path/to/VRSCTEST.conf \
pnpm ui
```

- `LAB_PUBLIC=1` makes `/lab/api/...` and `/lab/out/...` answer every caller, also through a proxy.
  A browser call must still come from the page at `PUBLIC_ORIGIN` (another site gets 403). Without
  the switch, the lab answers only this computer, as above.
- `PUBLIC_ORIGIN` is the address that visitors and phones use, with the path prefix. It goes into
  every QR code (`<PUBLIC_ORIGIN>/data/<id>`, `<PUBLIC_ORIGIN>/response/<id>`). It is required: without
  it the server does not start in public mode.
- `BASE_PATH` is the path prefix of the proxy. The page loads its files and calls the lab under it.
  The server accepts paths with or without the prefix, so the proxy may keep it or remove it.
- Use pnpm (`pnpm install`, `pnpm ui`). The project pins its dependencies in `pnpm-lock.yaml`.
- The lab signs with the identities of the VRSCTEST daemon in `VRSCTEST_CONF`. **Any visitor can make
  these Testnet identities sign test credentials, passes and share requests.** Use an identity made
  for this. The server does not start in public mode unless that daemon answers and is VRSCTEST.
- Limits: a JSON body over 100 kB is refused (413), a share response over its size limit too, and the
  lab keeps at most `LAB_MAX_OUTPUTS` outputs (default 300); the oldest are removed. No route returns
  RPC settings, keys or files outside the lab's output folder.

## Updating the Verus libraries

```bash
pnpm update-verus-libs
```

This pins `verus-typescript-primitives`, `verusid-ts-client`, `verusd-rpc-ts-client` and
`@bitgo/utxo-lib` (VerusCoin `utxo-lib-verus`) to the newest official VerusCoin commits, for both
tools, and updates `pnpm-lock.yaml`.

## License

MIT
