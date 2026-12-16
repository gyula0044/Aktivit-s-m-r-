# ROB RUN Activity Tracker

Discord check-in/check-out activity tracker for ROB RUN Hungary.

## Setup
1. Create a Discord application/bot and enable Guild Members intent only if needed (this bot does not require it).
2. Set `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`, `ADMIN_ROLE_ID` and optionally `ACTIVITY_CHANNEL_ID` in Railway.
3. Set `DATABASE_PATH=/data/activity.sqlite` and attach a Railway volume mounted at `/data`.
4. Deploy with Node 20+.
5. Run `/aktivitás-panel` in the desired channel to publish the check-in/check-out panel.

Commands: `/aktivitás`, `/heti`, `/havi`, `/topaktivitás`, `/aktivitás-játékos`, `/aktivitás-panel`, `/lezár-aktivitás`, `/reset-aktivitás`.

Check-in is self-reported using Discord buttons; it does not verify in-game presence.
