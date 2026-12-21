# ROB RUN Activity Tracker

Önálló Discord aktivitásmérő bot a ROB RUN Hungary közösséghez.

## Funkciók
- Játékidő indítása és lezárása Discord gombokkal.
- Élő panel a jelenleg aktív klántagokkal és az eltelt idővel.
- Napi, heti, havi és összesített aktivitás.
- Heti toplista és játékosonkénti statisztika.
- Adminisztrátori lezárás és megerősítést kérő nullázás.
- Figyelmeztetés 1 óra 55 perc után; ha nincs újraindítás, a mérés automatikusan lezárul 2 óránál.
- A mérés újraindítható a panel „Játékidő indítása” gombjával.

## Railway beállítás
1. Hozz létre egy külön Discord alkalmazást és botot ehhez a szolgáltatáshoz.
2. Kapcsold be a **Server Members Intent** opciót a Discord Developer Portalon (a toplista tagjainak lekéréséhez).
3. Állítsd be a Railway változókat: `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`, `ADMIN_ROLE_ID`.
4. Opcionális: `CLAN_ROLE_IDS` – a klántagságot jelölő Discord szerepkör-azonosítók vesszővel elválasztva. Ha üres, a bot a „ klán tag” végződésű rangokat ismeri fel.
5. Opcionális: `ACTIVITY_CHANNEL_ID` – ide küldi a 2 órás emlékeztetőket, ha a panel még nincs beállítva.
6. Csatlakoztass egy Railway Volume-ot a `/data` útvonalhoz, és állítsd be: `DATABASE_PATH=/data/activity.sqlite`.
7. Indítsd el a szolgáltatást Node.js 20 vagy újabb verzióval.
8. Futtasd az `/aktivitas-panel` parancsot a kívánt csatornában.

## Parancsok
- `/aktivitás` – összesített saját idő
- `/napi` – mai aktivitás
- `/heti` – heti aktivitás
- `/havi` – havi aktivitás
- `/topaktivitás` – heti toplista
- `/aktivitas-jatekos` – játékos statisztikái
- `/aktivitas-panel` – panel közzététele
- `/lezar-aktivitas` – adminisztrátori lezárás
- `/reset-aktivitas` – megerősítéssel végzett nullázás

**Fontos:** a mérés Discordos bejelentkezésen alapul, nem ellenőrzi automatikusan a játékbeli jelenlétet.
