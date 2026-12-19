# Start Sheba-Care F01 on Windows

This workspace implements **Live Pharmacy Inventory and Price Management** with React/Vite, Express, Mongoose and Socket.IO. The pharmacy workspace follows the Figma inventory and history layouts. Operators apply for access, an administrator reviews the application, and approved pharmacy accounts can manage inventory. A separate patient-facing Medicine Offers page reads the same database.

## Add the starter files to your existing repository

1. Extract the ZIP to a folder outside your repository, such as `E:\CSE471\Backups\F01-starter`. Open that folder to confirm it contains `package.json`, `backend`, and `frontend`.
2. Open PowerShell and go to your existing clone:

   ```powershell
   Set-Location 'E:\CSE471\Projects\sheba-care'
   git status --short --branch
   git switch -c feature/f01-inventory
   ```

   If the branch already exists, inspect it before copying. A successful switch will keep your untracked instruction file available.
3. Copy `package.json`, `package-lock.json`, `.nvmrc`, `backend`, `frontend` and `docs` from the extracted ZIP to the repo root. If Windows reports a conflict, inspect the existing item first. The ZIP contains neither a root README nor a root .gitignore, so keep yours.
4. Open `.gitignore.f01` inside the extracted files. Add any missing patterns to your repository’s root `.gitignore`. Keep `.gitignore.f01` outside the repo.
5. From the repo root run:

   ```powershell
   npm.cmd ci
   npm.cmd test
   npm.cmd run build
   git status --short
   ```

   Your working Node 24.11.0 meets the starter’s declared minimum. `.nvmrc` records the existing team baseline of 24.22.2. PowerShell can run `npm.cmd` without changing execution policy. The install follows the lockfile and uses your configured E: npm cache. When staging the first commit, select the starter files explicitly so the untracked instruction file stays out of the commit.

## Connect to Atlas

1. Sign into [MongoDB Atlas](https://cloud.mongodb.com/). Use the team’s existing project and cluster if they exist. Otherwise create the Sheba-Care project and a **Free** cluster. Keep this as one team cluster.
2. In Atlas **Database Access**, create or select your own database user. For this first run grant `readWrite` scoped to `sheba_care_test_taysir`. Add separate access to `sheba_care_dev` when you start sharing integration data. Each teammate should get their own scoped database credential.
3. In **Network Access**, add your current public IP. Use Atlas’s **Add Current IP Address** action from the laptop that will run Express.
4. On your cluster use **Connect → Drivers → Node.js**, copy the connection template, and fill in the database user’s password locally. Percent-encode reserved characters in username/password when inserting them into the URI. Atlas account credentials and database credentials are separate.
5. From the repository root run:

   ```powershell
   if (-not (Test-Path '.\backend\.env')) {
       Copy-Item '.\backend\.env.example' '.\backend\.env'
   }
   git check-ignore backend/.env
   ```

   Confirm the last command prints `backend/.env`. Open that file in VS Code. Set `MONGODB_URI` to your actual private connection string and `MONGODB_DB=sheba_care_test_taysir`. Keep port 5000 for the Vite proxy. Store the URI only in this backend file.

6. Verify the connection and persist the first stock movement:

   ```powershell
   npm.cmd run db:check
   npm.cmd run demo:f01
   ```

The demo initializes the F01 collections and indexes, creates a synthetic verified pharmacy and exact medicine product, publishes an offer with 10 tablets and records a 30-tablet stock receipt. It prints the resulting history and leaves 40 available at ৳1.20 per tablet on a fresh test database. Running it again replays the original commands without adding another 30 tablets. The test database is separate from later shared development and instructor demo data.

## Open the app

Start these in two terminals from the repo root:

```powershell
npm.cmd run dev:server
```

```powershell
npm.cmd run dev:client
```

Open **http://127.0.0.1:5173** for the public home or **http://127.0.0.1:5173/medicine-offers** for medicine offers. After the demo, the Example Pharmacy offer should appear. The Express API health endpoint is **http://127.0.0.1:5000/api/v1/health**. To see a live refresh on a fresh test database, start both servers and open the page before running the demo in a third terminal. The browser reloads the list when Express sees a committed MongoDB change. The local server is bound to the loopback interface.

If the database check fails, start with the URI, database credentials, and the Atlas IP entry. If the socket stream cannot open, **Refresh offers** still reads fresh database records. Atlas and cross-laptop behavior should be checked before marking the live feature complete.

## Test a patient account

1. Open **http://127.0.0.1:5173** and choose **Create a patient account**. Use a test email and a unique password of at least 12 characters.
2. Check that the patient home opens and that it is still available after refreshing.
3. Open **Medicine offers** in the header and verify that Example Pharmacy still has 40 tablets after the F01 demo.
4. Return to **My account**, sign out, and sign in again.

The backend creates account and session indexes in the same database already configured in the backend environment. The local frontend origin is `http://127.0.0.1:5173`; set `APP_ORIGIN` to your web origin when deploying a same-origin HTTPS frontend and API.

## What this starts

The service validates whole selling units and integer price amounts in poisha. It checks a verified pharmacy and an active operator membership, keeps reserved units available for existing pickups, and updates the offer and its ledger in a single transaction. The service includes receipt, walk-in sale, adjustment, price, and listing operations. The current demo exercises the publish and receipt operations through a local command. The authenticated pharmacy routes derive operator and pharmacy identity from the session and the stored pharmacy membership. Pickup reservation and batch workflows follow their assigned modules.

[Atlas Free cluster setup](https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/) · [Database users](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/) · [Connection requirements](https://www.mongodb.com/docs/atlas/connect-to-database-deployment/)

## Try the complete pharmacy workflow

Keep the backend configured for your isolated Atlas test database. Use test names and registration numbers for development.

1. From the repo root, run `npm.cmd run admin:create -- admin-f01@example.test`. Enter a new password of at least 12 characters when the terminal prompts you. Keep this password separate from your MongoDB credential. The command creates an administrator in the configured database.
2. Start `npm.cmd run dev:server` and `npm.cmd run dev:client` in separate terminals. From the public home, choose **Pharmacy portal → Apply for access**. Submit a test pharmacy application. Its status starts as **Application under review**.
3. Open `http://127.0.0.1:5173/home/admin` in a private browser window so it has a separate session. Sign in with the administrator account, review the test pharmacy, choose **Approve**, and enter a review reason.
4. Back in the pharmacy browser, click **Check status**. Open **Inventory → Add offer**, choose **Existing medicine**, select **Napa 500 mg**, and create an offer with zero opening stock.
5. Receive 100 units and record a sale of 10. Verify that inventory shows 90 available and **Movement history** includes the receipt and sale. Open the patient-facing Medicine Offers page in a separate browser profile or after signing out to confirm the public listing. Leave that page open while changing the price to verify live updates.

6. Choose **Add offer → New medicine** and enter a fictional medicine’s label details, unit price, and opening stock. **Publish offer** makes it visible on the public Medicine Offers page immediately. A matching shared catalog entry is reused when all six medicine fields match.
7. Open **Manage → Clear stock** and give a reason. The offer stays in inventory at zero units. Then use **Manage → Remove medicine** to clear the balance and hide the row from both inventory and public Medicine Offers. Both changes appear in **Movement history**. Clear and Remove require any open reservations to be completed or cancelled first.
8. To add a removed medicine again, choose it under **Add offer → Existing medicine** and enter a fresh price and opening stock.

Use `catalog_products` identifiers for integration. New pharmacy-owned entries stay scoped to that pharmacy while published offers remain public. Account recovery and team Module 1 integration are tracked separately.
