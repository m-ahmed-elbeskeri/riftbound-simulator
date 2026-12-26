@echo off
rem The play page with the network bot and the network coach, on http://localhost:5290 (what the old PC ran as
rem .claude\viewer-ux.cmd). Run from anywhere; it uses this clone. Needs: npm ci --legacy-peer-deps, the data
rem bundle unpacked (runs\cloud-results-5 ...), and rb_py built (cargo build -p rb-py --profile fast in riftbound-rs).
rem The coach and the post-ban deck list are on the viewer-play-ux branch until it is merged into main.
set ROOT=%~dp0..\..
set PORT=5290
set RB_NET_CHECKPOINT=%ROOT%\runs\cloud-results-5\network.pt;%ROOT%\runs\cloud-results-4\network.pt;%ROOT%\runs\cloud-results\network.pt
if not defined RB_PY_DLL set RB_PY_DLL=%ROOT%\riftbound-rs\target\fast\rb_py.dll
cd /d %ROOT%
npm run viewer:fast
