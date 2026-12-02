Momentum (Progression System) 6.0 - iPhone / iPad package

ONE app for every device. The iPhone logs, the iPad views, the PC is the workshop (dev.html).

Run on the iPhone / iPad (same as before):
1. Unzip, put the folder "Progression" where a-Shell can reach it (e.g. a-Shell's Documents).
2. In a-Shell:  cd Progression  then  python3 -m http.server 8080
3. Safari: http://localhost:8080/index.html  ->  Share -> Add to Home Screen.
After the first load the app works offline. Server running = files refresh in the background (new version from the next start).

Data: the first start loads tasks.csv + days.csv from this folder, then everything is kept in the device's storage.
Tools -> "Save tasks CSV as" / "Save days CSV as" opens the share sheet: Save to Files -> Google Drive -> Easy Updater.
Tools -> "Open CSV" loads an updated tasks.csv / days log from Files / Drive.

Updating from 5.x: your data stays (same storage). Just replace the files and open the app once with the server running.
