# ROB RUN Activity Tracker

Önálló Discord aktivitásmérő bot a ROB RUN Hungary közösséghez.

## Funkciók
- Játékidő indítása és lezárása Discord gombokkal.
- Élő panel a jelenleg aktív klántagokkal és az eltelt idővel.
- Napi, heti, havi és összesített aktivitás.
- Nyilvános, összesített `/top` lista minden olyan játékosról, akinek van elmentett játékideje.
- Adminisztrátori lezárás és megerősítést kérő nullázás.
- 3 órás mérési időszak.
- Figyelmeztetés 2 óra 55 percnél a kiválasztott csatornában, 5 perces megerősítési lehetőséggel.
- Megerősítés hiányában a mérés automatikusan lezárul 3 óránál.
- A `/duty csatorna:#csatorna` paranccsal kiválasztható a panel csatornája; a bot 10 percenként új panelüzenetet tesz közzé.

## Railway beállítás
1. Hozz létre egy külön Discord alkalmazást és botot ehhez a szolgáltatáshoz.
2. Kapcsold be a **Server Members Intent** opciót a Discord Developer Portalon (a toplista tagjainak lekéréséhez).
3. Állítsd be a Railway változókat: `DISCORD_TOKEN`, `GUILD_ID`, valamint `DATABASE_PATH=/data/activity.sqlite`. A bot a saját alkalmazásazonosítóját automatikusan a tokenből veszi, ezért külön `CLIENT_ID` nem szükséges.
4. Csatlakoztass egy Railway Volume-ot a `/data` útvonalhoz.
5. Indítsd el a szolgáltatást Node.js 20 vagy újabb verzióval.
6. Discordon nyisd meg: **Szerverbeállítások → Integrációk → Aktivitásmérő bot → Parancsok**.
7. A `/duty` parancsnál add hozzá azokat a rangokat, amelyek beállíthatják a panel csatornáját.
8. A `/top` nyilvános, és minden játékost listáz, akinek van elmentett játékideje. A duty panel gombjait továbbra is a „ klán tag” végződésű rangok használhatják.

## Parancsok
- `/aktivitás` – összesített saját idő
- `/napi` – mai aktivitás
- `/heti` – heti aktivitás
- `/havi` – havi aktivitás
- `/top` – nyilvános, összesített toplista minden korábbi játékossal
- `/aktivitas-jatekos` – játékos statisztikái
- `/duty csatorna:#csatorna` – panel csatornájának kiválasztása és automatikus 10 perces közzététel
- `/lezar-aktivitas` – adminisztrátori lezárás
- `/reset-aktivitas` – megerősítéssel végzett nullázás

**Fontos:** a mérés Discordos bejelentkezésen alapul, nem ellenőrzi automatikusan a játékbeli jelenlétet. A klántag-jogosultságot a „ klán tag” végződésű Discord-rangok adják.
