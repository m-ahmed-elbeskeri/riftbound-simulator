@echo off
rem Train the bot (expert iteration) on Yi, Vex and Kennen, then rate every difficulty tier.
rem Close the window (or Ctrl+C) to stop at any time: every champion found so far
rem is already in models\current, which the game plays.
rem Workers: 4 by default, which this PC runs safely with the entity networks.
rem With Chrome, Epic, Steam and NVIDIA Broadcast closed, more is fine:
rem set WORKERS=6 before running (or "auto" for one per core).
rem Keep the PC awake while this runs (sleep stalls a generation for hours).
rem Needs Python with PyTorch (the entity networks train there, on the GPU).
rem
rem v9: the entity networks. Every card is its own input (name, owner, zone,
rem might, keywords, what lasts only this turn...), read by a small
rem transformer, so the bot knows which cards are on the board instead of only
rem counts and totals. Starts from entity1 (trained on 260 games of v8
rem self-play; it beat v8 82 of 150), with those games in its first
rem generations' training data. Each generation's games go to disk as they
rem finish, so memory stays flat.
rem v9.1: tree search. The old search only judged the position right after
rem each move, so it was no stronger than the network and training stalled at
rem 50%% for four generations (and 2-turn playouts were too slow: 7+ minutes a
rem game). The tree search looks through both players' moves, one network call
rem per simulation; with the same networks it beat the old search 36 of 54.
rem Self-play uses 64 simulations, the arena 32 (it only compares networks).
rem v8: starts from the current champion (v7). Adds expert games from
rem modelsexpertsources.json (curated human and Claude wins) at 20%% of policy
rem training, and reports how often each version picks the expert move.
rem v7: started from the v6 champions, widened to the new features (open runes,
rem ready reactions, lone defenders, safe holds, scoring). A candidate is
rem promoted when it is better overall with 90%% confidence and not clearly
rem worse in any matchup.
rem
rem Decks: each side's deck is drawn on its own from DECKS, so a third of the
rem games are mirrors and the rest are cross-matchups. Add a deck by adding it
rem to DECKS (a stock name like teemo, or a path to a deck .json).
cd /d "%~dp0"
if "%WORKERS%"=="" set WORKERS=4
set DECKS=yi,vex,kennen
title Riftbound training
echo.
echo  ============================================================
echo    Riftbound bot training                started %date% %time:~0,5%
echo  ============================================================
echo    Decks:    %DECKS%   (mirrors and cross-matchups)
echo    Workers:  %WORKERS%   (set WORKERS=6 first for more, with big apps closed)
echo    Steps:    1. build   2. train 8 generations   3. rate the tiers
echo    The window title shows live progress, so you can check it
echo    from the taskbar. Each generation takes roughly 35 to 60 min.
echo  ============================================================
echo.
echo [1/3] Building the simulator...
call npm run build:sim >nul || goto :fail
echo       done.
echo.
echo [2/3] Training
node dist\exit.mjs --net entity --dir models\exit9 --value models\entity1\value.json --policy models\entity1\policy.json --seed-data runs\entity-boot\data,runs\entity-boot\data2 --buffer 4 --decks %DECKS% --search tree --gens 8 --games 120 --arena 200 --confidence 1.28 --sims 64 --ms 100000 --arena-sims 32 --epochs 6 --expert models/expert/sources.json --expert-share 0.2 --publish models\current --name exit-v9 || goto :fail
echo.
echo [3/3] Rating the tiers: each neighbouring pair plays 60 games on %DECKS%
title Riftbound training: tier ladder
set L=value=models/current/best-value.json;policy=models/current/best-policy.json
node dist\ladder.mjs --neighbours 1 --games 60 --decks %DECKS% --name tier-ladder --agents "random|greedy:temp=0.08|greedy|gumbel:ms=1000,sims=40@%L%|gumbel:ms=2200,sims=96@%L%|gumbel:cheat=1,rollout=1,ms=2200,sims=96@%L%" || goto :fail
echo.
echo  ============================================================
echo    All done at %time:~0,5%.
echo    The game already plays the newest champion (models\current).
echo    Ladder report: newest runs\tier-ladder folder, report.md
echo  ============================================================
title Riftbound training: finished
pause
exit /b 0
:fail
echo.
echo Something failed; see the messages above.
title Riftbound training: FAILED
pause
exit /b 1
