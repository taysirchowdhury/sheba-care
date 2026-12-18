# F03 · Location-aware doctor discovery

Use the existing Sheba-Care frontend and backend. Add a Geoapify key to the private `backend/.env` as `GEOAPIFY_API_KEY` and restart the backend. The same server-side key serves forward geocoding and static map previews. It is never included in frontend configuration or an image URL sent to the browser.

## Doctor demo

1. Apply through the Doctor portal and have an administrator approve the test account.
2. Open **Doctor portal → Practice listing**. Fill in the public clinic name, specialty, consultation fee in BDT, practice area and street address.
3. Choose **Find address on map** and select an address result that matches the practice. You can also select **Choose on map**, click or drag a pin to the actual clinic, and choose **Confirm pin**. The server checks the area and preserves the coordinates you selected. Inspect the location and choose **Save and publish**. Use a real public test address you can verify. Area-only geocoder results are not accepted as clinic locations.
4. Reopen the editor to verify persistence. Fee and specialty edits can reuse the confirmed pin. Changing the address or area requires a new confirmed match. Turning off **Visible to patients** hides the practice without deleting it.

## Patient demo

1. Open **Doctors**. View a published doctor's specialty, clinic, street address and consultation fee, then open its map.
2. Search by name, specialty or practice area. For distance, pick a geocoded area under **Search nearby** (or explicitly choose **Use my location**), select a radius and run the search.
3. Verify radius filtering and nearest-first ordering. Distances are straight-line. An administrator suspension or a hidden listing removes the practice and its map from the directory.
4. Try an unusable address in the editor. The app reports the failed lookup and leaves the existing public listing intact.

## Data and boundaries

The approved doctor's account owns one practice listing. The account ID is stable for future scheduling integration. The embedded listing includes the public practice fields, the confirmed GeoJSON point and a revision for conflict detection. The doctor directory applies a MongoDB 2dsphere index. Temporary lookup candidates expire and can only be confirmed by the requesting doctor against the same address. Existing approved accounts appear in doctor search after confirming and publishing a practice.

F03 is independent of consultation scheduling and booking. Internal test fixtures exercise the application and storage logic. A real Geoapify key is needed to verify provider results and live map rendering with your own test addresses.
