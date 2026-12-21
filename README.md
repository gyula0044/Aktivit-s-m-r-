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
3. Állítsd be a Railway változókat: `DISCORD_TOKEN`, `GUILD_ID`, valamint `DATABASE_PATH=/data/activity.sqlite`. A bot a saját alkalmazásazonosítóját automatikusan a tokenből veszi, ezért külön `CLIENT_ID` nem szükséges.
4. Csatlakoztass egy Railway Volume-ot a `/data` útvonalhoz.
5. Indítsd el a szolgáltatást Node.js 20 vagy újabb verzióval.
6. Discordon nyisd meg: **Szerverbeállítások → Integrációk → Aktivitásmérő bot → Parancsok**.
7. Az `/aktivitas-panel` parancsnál add hozzá azokat a rangokat, amelyek előhívhatják a panelt. Alapértelmezés szerint csak a szerveradminok és az általad engedélyezett rangok használhatják a parancsot.
8. Az emlékeztetőket a bot a panel csatornájába küldi. A panel gombjait továbbra is a „ klán tag” végződésű rangok használhatják.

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

**Fontos:** a mérés Discordos bejelentkezésen alapul, nem ellenőrzi automatikusan a játékbeli jelenlétet. A klántag-jogosultságot a „ klán tag” végződésű Discord-rangok adják.
