require("dotenv").config();
process.env.TZ = process.env.TIME_ZONE || "Europe/Budapest";
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, ChannelType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  PermissionFlagsBits
} = require("discord.js");
const Database = require("better-sqlite3");
const fs = require("node:fs");
const path = require("node:path");

const required = ["DISCORD_TOKEN", "GUILD_ID"];
for (const key of required) if (!process.env[key]) throw new Error("Missing environment variable: " + key);

const dbPath = process.env.DATABASE_PATH || "/data/activity.sqlite";
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS sessions (
 id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
 started_at INTEGER NOT NULL, ended_at INTEGER, closed_by TEXT
);
CREATE TABLE IF NOT EXISTS resets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
 user_id TEXT, reset_at INTEGER NOT NULL, scope TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
 guild_id TEXT PRIMARY KEY, channel_id TEXT, message_id TEXT, last_panel_post_at INTEGER,
 allowed_role_id TEXT
);
try { db.exec("ALTER TABLE settings ADD COLUMN allowed_role_id TEXT"); } catch (e) { if (!String(e.message).includes("duplicate column")) throw e; }
CREATE TABLE IF NOT EXISTS imports (
 source TEXT PRIMARY KEY, imported_at INTEGER NOT NULL,
 sessions_count INTEGER NOT NULL, resets_count INTEGER NOT NULL,
 active_sessions_closed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(guild_id,user_id,started_at);
`);
try { db.exec("ALTER TABLE sessions ADD COLUMN reminder_sent_at INTEGER"); } catch (e) { if (!String(e.message).includes("duplicate column")) throw e; }
try { db.exec("ALTER TABLE settings ADD COLUMN last_panel_post_at INTEGER"); } catch (e) { if (!String(e.message).includes("duplicate column")) throw e; }
const SESSION_DURATION_MS = 3 * 60 * 60 * 1000;
const REMINDER_BEFORE_MS = 5 * 60 * 1000;
const PANEL_POST_INTERVAL_MS = 10 * 60 * 1000;

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });


const fmt = ms => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400), h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  return d ? `${d} nap ${String(h).padStart(2,"0")} óra ${String(m).padStart(2,"0")} perc`
    : `${String(h).padStart(2,"0")} óra ${String(m).padStart(2,"0")} perc`;
};
const dayStart = (now = new Date()) => { const d = new Date(now); d.setHours(0,0,0,0); return d.getTime(); };
const weekStart = (now = new Date()) => {
  const d = new Date(now); d.setHours(0,0,0,0);
  const day = (d.getDay()+6)%7; d.setDate(d.getDate()-day); return d.getTime();
};
const monthStart = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), 1).getTime();
const admin = interaction =>
  !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
const isClanRole = role =>
  !!role && !!role.name?.toLocaleLowerCase("hu-HU").endsWith(" klán tag");
const hasClanRole = (member, guild) => {
  const cachedRoles = member?.roles?.cache;
  if (cachedRoles?.some) return cachedRoles.some(isClanRole);
  const roleIds = Array.isArray(member?.roles) ? member.roles : [];
  return roleIds.some(id => isClanRole(guild?.roles?.cache?.get(id)));
};
const configuredActivityRoleId = guildId =>
  db.prepare("SELECT allowed_role_id FROM settings WHERE guild_id=?").get(guildId)?.allowed_role_id || null;
const hasActivityRole = (member, guildId) => {
  const roleId = configuredActivityRoleId(guildId);
  if (!roleId) return hasClanRole(member, member?.guild || client.guilds.cache.get(guildId));
  const cachedRoles = member?.roles?.cache;
  if (cachedRoles?.has) return cachedRoles.has(roleId);
  const roleIds = Array.isArray(member?.roles) ? member.roles : [];
  return roleIds.includes(roleId);
};
const canUseActivity = interaction => admin(interaction) || hasActivityRole(interaction.member, interaction.guildId);
const activityAccessDenied = {
  content: "❌ Nincs jogosultságod az aktivitásmérő használatához. Kérd az adminisztrátortól a beállított aktivitásmérő rangot.",
  ephemeral: true
};
const latestReset = (guildId, userId, since, period = "all") => {
  const scopes = period === "week" ? ["teljes","jatekos","heti"] : ["teljes","jatekos"];
  const placeholders = scopes.map(() => "?").join(",");
  const row = db.prepare(`SELECT MAX(reset_at) AS t FROM resets
    WHERE guild_id=? AND reset_at>=? AND (user_id IS NULL OR user_id=?) AND scope IN (${placeholders})`)
    .get(guildId, since, userId, ...scopes);
  return row?.t || since;
};
const sumFor = (guildId, userId, since, now = Date.now(), period = "all") => {
  const reset = latestReset(guildId, userId, since, period);
  const done = db.prepare(`SELECT COALESCE(SUM(ended_at - MAX(started_at, ?)),0) AS total
    FROM sessions WHERE guild_id=? AND user_id=? AND ended_at IS NOT NULL AND ended_at>?`)
    .get(reset, guildId, userId, reset).total;
  const active = db.prepare("SELECT started_at FROM sessions WHERE guild_id=? AND user_id=? AND ended_at IS NULL")
    .get(guildId, userId);
  return done + (active ? Math.max(0, now - Math.max(active.started_at, reset)) : 0);
};
const activeRows = guildId => db.prepare("SELECT user_id,started_at FROM sessions WHERE guild_id=? AND ended_at IS NULL ORDER BY started_at")
  .all(guildId);
const openSession = (guildId, userId) => db.prepare("SELECT * FROM sessions WHERE guild_id=? AND user_id=? AND ended_at IS NULL")
  .get(guildId, userId);
const panelEmbed = guildId => {
  const rows = activeRows(guildId), now = Date.now();
  const body = rows.length ? rows.map(x => `🟢 <@${x.user_id}> — **${fmt(now-x.started_at)}**`).join("\n") : "Jelenleg senki nincs bejelentkezve.";
  return new EmbedBuilder().setColor(0xD4AF37).setTitle("ROB RUN – Klán aktivitásmérő")
    .setDescription((configuredActivityRoleId(guildId) ? "A <@&"+configuredActivityRoleId(guildId)+"> rang tagjai használhatják a panelt." : "A klánranggal rendelkező tagok használhatják a panelt.")+"\\nA **Játékidő indítása** gombbal kezdd el a mérést, a **Játékidő lezárása** gombbal fejezd be.\\n\\n**Jelenleg aktív tagok:**\\n"+body)
    .setFooter({text:"A mérés Discordos bejelentkezésen alapul, nem ellenőrzi automatikusan a játékbeli jelenlétet."})
    .setTimestamp();
};
const panelRow = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("activity_checkin").setLabel("Játékidő indítása").setStyle(ButtonStyle.Success).setEmoji("▶️"),
  new ButtonBuilder().setCustomId("activity_checkout").setLabel("Játékidő lezárása").setStyle(ButtonStyle.Danger).setEmoji("⏹️")
);
async function processReminders() {
 const now = Date.now();
 const sessions = db.prepare("SELECT * FROM sessions WHERE ended_at IS NULL").all();
 for (const session of sessions) {
  const age = now - session.started_at;
  const setting = db.prepare("SELECT channel_id FROM settings WHERE guild_id=?").get(session.guild_id);
  const channelId = setting?.channel_id;

  if (age >= SESSION_DURATION_MS) {
   const endedAt = session.started_at + SESSION_DURATION_MS;
   db.prepare("UPDATE sessions SET ended_at=?,closed_by=? WHERE id=? AND ended_at IS NULL")
    .run(endedAt,"AUTO_NO_CONFIRM",session.id);
   if (channelId) {
    try {
     const channel = await client.channels.fetch(channelId);
     await channel.send({
      content:`⏹️ <@${session.user_id}> játékidőmérését automatikusan lezártam, mert 3 órán belül nem erősítette meg, hogy továbbra is játszik.`,
      allowedMentions:{users:[session.user_id]}
     });
    } catch (e) { console.error("Automatic session close notification failed:", e.message); }
   }
   await refreshPanel(session.guild_id);
   continue;
  }

  if (age >= SESSION_DURATION_MS - REMINDER_BEFORE_MS && !session.reminder_sent_at && channelId) {
   try {
    const channel = await client.channels.fetch(channelId);
    await channel.send({
     content:`⏰ <@${session.user_id}>! **5 perced van megerősíteni**, hogy még játszol. Ha nem reagálsz, a mérésed 3 óránál automatikusan leáll.`,
     components:[new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("activity_confirm:"+session.id)
       .setLabel("Még játszom – folytatás").setEmoji("✅").setStyle(ButtonStyle.Success)
     )],
     allowedMentions:{users:[session.user_id]}
    });
    db.prepare("UPDATE sessions SET reminder_sent_at=? WHERE id=? AND ended_at IS NULL").run(now,session.id);
   } catch (e) { console.error("Reminder send failed:", e.message); }
  }
 }
}
async function publishPanel(guildId, requestedChannelId=null) {
 const setting = db.prepare("SELECT * FROM settings WHERE guild_id=?").get(guildId);
 const channelId = requestedChannelId || setting?.channel_id;
 if (!channelId) return null;
 try {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || typeof channel.send !== "function") {
   console.error("Duty panel channel is not a text channel:",channelId);
   return null;
  }
  const message = await channel.send({embeds:[panelEmbed(guildId)],components:[panelRow()]});
  const now=Date.now();
  db.prepare(`INSERT INTO settings(guild_id,channel_id,message_id,last_panel_post_at)
   VALUES(?,?,?,?)
   ON CONFLICT(guild_id) DO UPDATE SET
    channel_id=excluded.channel_id,message_id=excluded.message_id,last_panel_post_at=excluded.last_panel_post_at`)
   .run(guildId,channelId,message.id,now);

  if (setting?.message_id && setting.message_id!==message.id) {
   try {
    const oldChannel = await client.channels.fetch(setting.channel_id || channelId);
    const oldMessage = await oldChannel.messages.fetch(setting.message_id);
    await oldMessage.edit({components:[]});
   } catch (e) { console.error("Previous duty panel cleanup failed:",e.message); }
  }
  return message;
 } catch (e) {
  console.error("Duty panel publish failed:",e.message);
  return null;
 }
}
async function maybePublishScheduledPanel(guildId) {
 const setting=db.prepare("SELECT channel_id,last_panel_post_at FROM settings WHERE guild_id=?").get(guildId);
 if (!setting?.channel_id) return;
 if (!setting.last_panel_post_at || Date.now()-setting.last_panel_post_at>=PANEL_POST_INTERVAL_MS)
  await publishPanel(guildId,setting.channel_id);
}
async function refreshPanel(guildId) {
 const setting = db.prepare("SELECT * FROM settings WHERE guild_id=?").get(guildId);
 if (!setting?.channel_id || !setting?.message_id) return;
 try {
  const channel = await client.channels.fetch(setting.channel_id);
  const message = await channel.messages.fetch(setting.message_id);
  await message.edit({embeds:[panelEmbed(guildId)],components:[panelRow()]});
 } catch (e) { console.error("Panel refresh failed:",e.message); }
}
const commands = [
 new SlashCommandBuilder().setName("parancsok").setDescription("Az aktivitásmérő összes parancsának súgója"),
 new SlashCommandBuilder().setName("aktivitás").setDescription("Saját összesített játékidőd"),
 new SlashCommandBuilder().setName("napi").setDescription("Mai aktivitásod"),
 new SlashCommandBuilder().setName("heti").setDescription("Heti aktivitásod"),
 new SlashCommandBuilder().setName("havi").setDescription("Havi aktivitásod"),
 new SlashCommandBuilder().setName("top").setDescription("Minden korábban rögzített játékos összesített játékideje"),
 new SlashCommandBuilder().setName("aktivitas-jatekos").setDescription("Egy játékos aktivitása")
   .addUserOption(o=>o.setName("jatekos").setDescription("A játékos").setRequired(true)),
 new SlashCommandBuilder().setName("duty").setDescription("Aktivitásmérő panel és automatikus csatorna beállítása")
   .addChannelOption(o=>o.setName("csatorna").setDescription("A csatorna, ahová 10 percenként kikerül a panel").addChannelTypes(ChannelType.GuildText,ChannelType.GuildAnnouncement).setRequired(true))
   .setDefaultMemberPermissions(0),
 new SlashCommandBuilder().setName("aktivitás-jogosultság").setDescription("Beállítja, melyik rang használhatja az aktivitásmérőt")
   .setDefaultMemberPermissions(0)
   .addSubcommand(sub=>sub.setName("beallit").setDescription("Aktivitásmérő rang kiválasztása")
    .addRoleOption(o=>o.setName("rang").setDescription("Ezt a rangot kapó tagok használhatják").setRequired(true)))
   .addSubcommand(sub=>sub.setName("torol").setDescription("Visszaállítás az alapértelmezett klánrangra")),
 new SlashCommandBuilder().setName("lezar-aktivitas").setDescription("Egy játékos aktív mérésének adminisztrátori lezárása")
   .addUserOption(o=>o.setName("jatekos").setDescription("A játékos").setRequired(true)),
 new SlashCommandBuilder().setName("reset-aktivitas").setDescription("Aktivitási adatok nullázása (admin)")
   .addSubcommand(s=>s.setName("heti").setDescription("Mindenki heti idejének nullázása"))
   .addSubcommand(s=>s.setName("jatekos").setDescription("Egy játékos idejének nullázása")
     .addUserOption(o=>o.setName("tag").setDescription("Játékos").setRequired(true)))
   .addSubcommand(s=>s.setName("teljes").setDescription("Minden aktivitási adat nullázása"))
];
async function register() {
 const guild = await client.guilds.fetch(process.env.GUILD_ID);
 const rest = new REST({version:"10"}).setToken(process.env.DISCORD_TOKEN);
 await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id),
  {body:commands.map(c=>c.toJSON())});
}
client.once("ready", async () => {
 console.log(`Activity tracker online: ${client.user.tag} (${client.user.id})`);
 try {
  await register();
  console.log(`Slash commands registered for guild ${process.env.GUILD_ID} using application ${client.user.id}.`);
 } catch(e) {
  console.error("Command registration failed. Check that this bot is invited to the configured server with applications.commands scope, and that GUILD_ID is correct:",e); 
 }
 setInterval(async()=>{
  for(const g of client.guilds.cache.values()) {
   await maybePublishScheduledPanel(g.id);
   await refreshPanel(g.id);
  }
  await processReminders();
 }, 60_000);
 for(const g of client.guilds.cache.values()) await refreshPanel(g.id);
});
client.on("interactionCreate", async interaction => {
 try {
  if (interaction.isButton() && interaction.customId.startsWith("activity_confirm:")) {
   const sessionId=interaction.customId.slice("activity_confirm:".length);
   const active=db.prepare("SELECT * FROM sessions WHERE id=? AND guild_id=? AND user_id=? AND ended_at IS NULL")
    .get(Number(sessionId),interaction.guildId,interaction.user.id);
   if(!active) return interaction.reply({content:"Ez a mérés már lezárult, vagy nem a te megerősítésed.",ephemeral:true});
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const now=Date.now();
   if(now-active.started_at>=SESSION_DURATION_MS) {
    db.prepare("UPDATE sessions SET ended_at=?,closed_by=? WHERE id=? AND ended_at IS NULL")
     .run(active.started_at+SESSION_DURATION_MS,"AUTO_NO_CONFIRM",active.id);
    await interaction.reply({content:"⏹️ Lejárt a 3 órás időszak, a mérésed lezárult. Indíts új mérést a duty panelen.",ephemeral:true});
    await refreshPanel(interaction.guildId);
    return;
   }
   db.prepare("UPDATE sessions SET ended_at=?,closed_by=? WHERE id=?").run(now,"CONFIRMED_RENEWAL",active.id);
   db.prepare("INSERT INTO sessions(guild_id,user_id,started_at) VALUES(?,?,?)").run(interaction.guildId,interaction.user.id,now);
   await interaction.reply({content:"✅ Köszönöm! A játékidőmérés újabb 3 órára folytatódik.",ephemeral:true});
   await refreshPanel(interaction.guildId);
   return;
  }
  if (interaction.isButton() && ["activity_checkin","activity_checkout"].includes(interaction.customId)) {
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const guildId=interaction.guildId, userId=interaction.user.id, now=Date.now();
   if(interaction.customId==="activity_checkin"){
    const active = openSession(guildId,userId);
    if(active && now-active.started_at < SESSION_DURATION_MS-REMINDER_BEFORE_MS)
     return interaction.reply({content:"Már aktív a mérésed. A 3 órás időszak végéig ne indíts új mérést!",ephemeral:true});
    if(active) db.prepare("UPDATE sessions SET ended_at=? WHERE id=?").run(now,active.id);
    db.prepare("INSERT INTO sessions(guild_id,user_id,started_at) VALUES(?,?,?)").run(guildId,userId,now);
    await interaction.reply({content:active ? "🔄 Újraindítottam a 3 órás aktivitási időszakodat!" : "✅ Elindítottam a játékidőd mérését!",ephemeral:true});
   } else if(interaction.customId==="activity_checkout"){
    const active=openSession(guildId,userId);
    if(!active) return interaction.reply({content:"Nincs aktív mérésed.",ephemeral:true});
    db.prepare("UPDATE sessions SET ended_at=? WHERE id=?").run(now,active.id);
    await interaction.reply({content:`⏹️ Lezártam a mérésed. Időtartam: **${fmt(now-active.started_at)}**`,ephemeral:true});
   }
   await refreshPanel(guildId); return;
  }
  if(!interaction.isChatInputCommand()) return;
  const guildId=interaction.guildId, userId=interaction.user.id, now=Date.now();
  const name=interaction.commandName;
  if(name==="aktivitás-jogosultság"){
   if(!admin(interaction)) return interaction.reply({content:"Ehhez rendszergazdai jogosultság szükséges.",ephemeral:true});
   const sub=interaction.options.getSubcommand();
   if(sub==="beallit"){
    const role=interaction.options.getRole("rang",true);
    if(role.managed) return interaction.reply({content:"Ezt a bot által kezelt rangot nem lehet kiválasztani.",ephemeral:true});
    db.prepare(`INSERT INTO settings(guild_id,allowed_role_id) VALUES(?,?)
     ON CONFLICT(guild_id) DO UPDATE SET allowed_role_id=excluded.allowed_role_id`)
     .run(interaction.guildId,role.id);
    await refreshPanel(interaction.guildId);
    return interaction.reply({content:`✅ Az aktivitásmérőt mostantól a ${role} rang tagjai és az adminisztrátorok használhatják. A korábbi klánrang-alapú hozzáférés felülíródott.`,ephemeral:true,allowedMentions:{parse:[]}});
   }
   db.prepare("UPDATE settings SET allowed_role_id=NULL WHERE guild_id=?").run(interaction.guildId);
   await refreshPanel(interaction.guildId);
   return interaction.reply({content:"✅ Visszaállítottam az alapértelmezett jogosultságot: a klánranggal rendelkező tagok és az adminisztrátorok használhatják az aktivitásmérőt.",ephemeral:true});
  }
  if(name==="parancsok"){
   const help=new EmbedBuilder().setColor(0xD4AF37)
    .setTitle("📖 ROB RUN HUNGARY | Aktivitás Mérő – Parancsok")
    .setDescription("A játékidő méréséhez, statisztikákhoz és a panel kezeléséhez használható parancsok.")
    .addFields(
     {name:"⏱️ Saját aktivitás",value:"`/aktivitás` – Összesített játékidőd.\n`/napi` – Mai játékidőd.\n`/heti` – Heti játékidőd.\n`/havi` – Havi játékidőd."},
     {name:"🏆 Statisztikák",value:"`/top` – Nyilvános, összesített toplista minden korábban rögzített játékossal.\n`/aktivitas-jatekos jatekos:` – Egy játékos heti, havi és összesített ideje."},
     {name:"🟢 Panel és mérés",value:"`/duty csatorna:` – Kiválasztja a panel csatornáját; a panel 10 percenként automatikusan újra megjelenik. A panel gombjaival indítható és lezárható a mérés.\nA mérés 3 órás, 2 óra 55 percnél megerősítést kér."},
     {name:"🔐 Adminisztrátori parancsok",value:"`/aktivitás-jogosultság beallit rang:` – Kiválasztja, melyik rang használhatja az aktivitásmérőt.\n`/aktivitás-jogosultság torol` – Visszaállítja az alapértelmezett klánrangot.\n`/lezar-aktivitas jatekos:` – Egy játékos aktív mérésének lezárása.\n`/reset-aktivitas heti` – Heti idők nullázása.\n`/reset-aktivitas jatekos tag:` – Egy játékos idejének nullázása.\n`/reset-aktivitas teljes` – Minden aktivitási adat nullázása."},
     {name:"ℹ️ Jogosultságok",value:"A személyes aktivitási parancsokat a beállított rang tagjai és az adminisztrátorok használhatják. A `/top` továbbra is nyilvános."}
    ).setFooter({text:"Rob Run Hungary • Aktivitás Mérő"});
   return interaction.reply({embeds:[help],ephemeral:true});
  }
  if(name==="aktivitás"||name==="napi"||name==="heti"||name==="havi"){
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const since=name==="napi"?dayStart():name==="heti"?weekStart():name==="havi"?monthStart():0;
   const period=name==="heti"?"week":"all";
   return interaction.reply({content:`📊 ${name==="aktivitás"?"Összesített":name==="napi"?"Mai":name==="heti"?"Heti":"Havi"} aktivitásod: **${fmt(sumFor(guildId,userId,since,now,period))}**`,ephemeral:true});
  }
  if(name==="top"){
   const ids=db.prepare("SELECT DISTINCT user_id FROM sessions WHERE guild_id=?").all(guildId).map(x=>x.user_id);
   const ranked=ids.map(id=>({id,time:sumFor(guildId,id,0,now,"all")}))
    .filter(x=>x.time>0).sort((a,b)=>b.time-a.time);
   const pageSize=25;
   const pages=[];
   for(let i=0;i<ranked.length;i+=pageSize) {
    const page=ranked.slice(i,i+pageSize);
    const lines=page.map((x,j)=>`**${i+j+1}.** <@${x.id}> — **${fmt(x.time)}**`).join("\n");
    pages.push(new EmbedBuilder().setColor(0xD4AF37)
     .setTitle("🏆 ROB RUN HUNGARY | ÖSSZESÍTETT TOP JÁTÉKOSOK")
     .setDescription(lines)
     .setFooter({text:`Összesen ${ranked.length} játékos • ${i+1}–${i+page.length}. hely`}));
   }
   if(!pages.length) pages.push(new EmbedBuilder().setColor(0xD4AF37).setTitle("🏆 ÖSSZESÍTETT TOP JÁTÉKOSOK").setDescription("Még nincs elmentett játékidő."));
   await interaction.deferReply({ephemeral:false});
   for(let i=0;i<pages.length;i+=10) {
    const embeds=pages.slice(i,i+10);
    if(i===0) await interaction.editReply({embeds,allowedMentions:{parse:[]}});
    else await interaction.followUp({embeds,allowedMentions:{parse:[]}});
   }
   return;
  }
  if(name==="aktivitas-jatekos"){
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const target=interaction.options.getUser("jatekos");
   const targetMember=await interaction.guild.members.fetch(target.id).catch(()=>null);
   if(!targetMember || (!hasActivityRole(targetMember,guildId)&&!admin(interaction))) return interaction.reply({content:"Csak az aktivitásmérő ranggal rendelkező tag aktivitását kérheted le.",ephemeral:true});
   return interaction.reply({content:`📊 <@${target.id}> heti aktivitása: **${fmt(sumFor(guildId,target.id,weekStart(),now,"week"))}**\nHavi aktivitása: **${fmt(sumFor(guildId,target.id,monthStart(),now,"all"))}**\nÖsszesen: **${fmt(sumFor(guildId,target.id,0,now,"all"))}**`,ephemeral:true});
  }
  if(name==="duty"){
   const selected=interaction.options.getChannel("csatorna",true);
   if(!selected.isTextBased()||typeof selected.send!=="function")
    return interaction.reply({content:"Válassz egy szöveges csatornát.",ephemeral:true});
   const message=await publishPanel(guildId,selected.id);
   if(!message) return interaction.reply({content:"Nem sikerült közzétenni a panelt. Ellenőrizd, hogy a bot láthatja és írhatja-e a csatornát.",ephemeral:true});
   return interaction.reply({content:`✅ A duty panel beállítva: ${selected}. A bot 10 percenként új panelt tesz közzé ebben a csatornában.`,ephemeral:true});
  }
  if(name==="lezar-aktivitas"){
   if(!admin(interaction)) return interaction.reply({content:"Ehhez nincs jogosultságod.",ephemeral:true});
   const target=interaction.options.getUser("jatekos"), active=openSession(guildId,target.id);
   if(!active) return interaction.reply({content:"Ennek a játékosnak nincs aktív mérése.",ephemeral:true});
   db.prepare("UPDATE sessions SET ended_at=?,closed_by=? WHERE id=?").run(now,interaction.user.id,active.id);
   await refreshPanel(guildId);
   return interaction.reply({content:`Adminisztrátorként lezártam <@${target.id}> mérését. Rögzített idő: **${fmt(now-active.started_at)}**`});
  }
  if(name==="reset-aktivitas"){
   if(!admin(interaction)) return interaction.reply({content:"Ehhez nincs jogosultságod.",ephemeral:true});
   const sub=interaction.options.getSubcommand();
   const target=sub==="jatekos"?interaction.options.getUser("tag"):null;
   const description=sub==="teljes"?"MINDEN aktivitási adat végleges törlése":sub==="heti"?"Mindenki heti aktivitásának nullázása":"A kiválasztott játékos aktivitásának nullázása";
   const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("reset_yes:"+sub+":"+(target?.id||"all")).setLabel("Igen, nullázás").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("reset_no").setLabel("Mégse").setStyle(ButtonStyle.Secondary)
   );
   return interaction.reply({content:`⚠️ Biztosan végrehajtod? **${description}**. Az aktív mérések folytatódnak, nem jelentkeztetem ki a játékosokat.`,components:[row],ephemeral:true});
  }
 } catch(e){ console.error(e); if(interaction.isRepliable()&&!interaction.replied&&!interaction.deferred) await interaction.reply({content:"Hiba történt a művelet közben.",ephemeral:true}).catch(()=>{}); }
});
client.on("interactionCreate", async interaction=>{
 if(!interaction.isButton()||!interaction.customId.startsWith("reset_")) return;
 try{
  if(!admin(interaction)) return interaction.reply({content:"Ehhez nincs jogosultságod.",ephemeral:true});
  if(interaction.customId==="reset_no") return interaction.update({content:"A nullázás megszakítva.",components:[]});
  const [,sub,target]=interaction.customId.split(":"), now=Date.now(), guildId=interaction.guildId;
  if(sub==="teljes"){
   db.prepare("DELETE FROM sessions WHERE guild_id=? AND ended_at IS NOT NULL").run(guildId);
   db.prepare("DELETE FROM resets WHERE guild_id=?").run(guildId);
   db.prepare("INSERT INTO resets(guild_id,reset_at,scope) VALUES(?,?,?)").run(guildId,now,"teljes");
  } else if(sub==="heti"){
   db.prepare("INSERT INTO resets(guild_id,reset_at,scope) VALUES(?,?,?)").run(guildId,now,"heti");
  } else {
   db.prepare("INSERT INTO resets(guild_id,user_id,reset_at,scope) VALUES(?,?,?,?)").run(guildId,target,now,"jatekos");
  }
  await interaction.update({content:"✅ A nullázás megtörtént. Az aktív mérések tovább futnak.",components:[]});
  await refreshPanel(guildId);
 }catch(e){console.error(e);}
});
client.login(process.env.DISCORD_TOKEN);
