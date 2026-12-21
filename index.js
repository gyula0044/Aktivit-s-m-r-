require("dotenv").config();
process.env.TZ = process.env.TIME_ZONE || "Europe/Budapest";
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  PermissionFlagsBits
} = require("discord.js");
const Database = require("better-sqlite3");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");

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
 guild_id TEXT PRIMARY KEY, channel_id TEXT, message_id TEXT
);
CREATE TABLE IF NOT EXISTS imports (
 source TEXT PRIMARY KEY, imported_at INTEGER NOT NULL,
 sessions_count INTEGER NOT NULL, resets_count INTEGER NOT NULL,
 active_sessions_closed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(guild_id,user_id,started_at);
`);
try { db.exec("ALTER TABLE sessions ADD COLUMN reminder_sent_at INTEGER"); } catch (e) { if (!String(e.message).includes("duplicate column")) throw e; }

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });

function startLegacyImportReceiver() {
 const secret = process.env.ACTIVITY_MIGRATION_SECRET || "";
 if (!secret) return;
 const port = Number(process.env.MIGRATION_PORT || 8080);
 const route = "/internal/activity-import";
 const server = http.createServer(async (req, res) => {
  const reply = (status, body) => {
   res.writeHead(status, {"content-type":"application/json","cache-control":"no-store"});
   res.end(JSON.stringify(body));
  };
  if (req.method !== "POST" || req.url !== route) return reply(404,{error:"not_found"});
  const auth = String(req.headers.authorization || "");
  const supplied = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const a = Buffer.from(supplied), b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a,b)) return reply(401,{error:"unauthorized"});
  try {
   const chunks=[]; let bytes=0;
   for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 10 * 1024 * 1024) return reply(413,{error:"payload_too_large"});
    chunks.push(chunk);
   }
   const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));
   const data=payload?.data;
   if (!data || !Array.isArray(data.sessions) || !Array.isArray(data.resets) || !data.settings || typeof data.settings !== "object")
    return reply(400,{error:"invalid_payload"});
   const source=String(payload.source || "raid-bot-activity.json");
   if (db.prepare("SELECT source FROM imports WHERE source=?").get(source))
    return reply(409,{error:"already_imported",source});
   const validId = value => typeof value === "string" && /^\d{5,25}$/.test(value);
   const now=Date.now(), maxFuture=now+5*60*1000;
   const preparedSessions=data.sessions.map((s,index)=>{
    const guild=String(s.guild_id||""), user=String(s.user_id||"");
    const start=Number(s.started_at);
    if(!validId(guild)||!validId(user)||!Number.isFinite(start)||start<=0||start>maxFuture)
     throw new Error("invalid_session_record_"+index);
    let end=s.ended_at==null?null:Number(s.ended_at);
    let closedBy=s.closed_by==null?null:String(s.closed_by);
    if(end!==null&&(!Number.isFinite(end)||end<start||end>maxFuture))
     throw new Error("invalid_session_end_"+index);
    if(end===null){
     const last=Number(s.last_checkin_at||start);
     end=Math.min(now,Math.max(start,last)+2*60*60*1000);
     closedBy="MIGRATION_AUTO_CLOSED";
    }
    const reminder=s.reminder_sent_at==null?null:Number(s.reminder_sent_at);
    if(reminder!==null&&!Number.isFinite(reminder))throw new Error("invalid_reminder_"+index);
    return {guild,user,start,end,closedBy,reminder};
   });
   const preparedResets=data.resets.map((r,index)=>{
    const guild=String(r.guild_id||""), user=r.user_id==null?null:String(r.user_id);
    const at=Number(r.reset_at), scope=String(r.scope||"");
    if(!validId(guild)||(user!==null&&!validId(user))||!Number.isFinite(at)||at<=0||at>maxFuture||
      !["teljes","jatekos","heti"].includes(scope)) throw new Error("invalid_reset_record_"+index);
    return {guild,user,at,scope};
   });
   const dbBackup=dbPath+".pre-legacy-import-"+now+".sqlite";
   await db.backup(dbBackup);
   const insert= db.transaction(()=>{
    const addSession=db.prepare("INSERT INTO sessions(guild_id,user_id,started_at,ended_at,closed_by,reminder_sent_at) VALUES(?,?,?,?,?,?)");
    for(const s of preparedSessions)addSession.run(s.guild,s.user,s.start,s.end,s.closedBy,s.reminder);
    const addReset=db.prepare("INSERT INTO resets(guild_id,user_id,reset_at,scope) VALUES(?,?,?,?)");
    for(const r of preparedResets)addReset.run(r.guild,r.user,r.at,r.scope);
    const closed=preparedSessions.filter(s=>s.closedBy==="MIGRATION_AUTO_CLOSED").length;
    db.prepare("INSERT INTO imports(source,imported_at,sessions_count,resets_count,active_sessions_closed) VALUES(?,?,?,?,?)")
     .run(source,now,preparedSessions.length,preparedResets.length,closed);
    return {sessions:preparedSessions.length,resets:preparedResets.length,activeSessionsClosed:closed,
      uniquePlayers:new Set(preparedSessions.map(s=>s.guild+":"+s.user)).size,
      guilds:new Set(preparedSessions.map(s=>s.guild)).size, backup:dbBackup};
   });
   const result=insert();
   console.log("Legacy activity import completed:",JSON.stringify({source,sessions:result.sessions,resets:result.resets,activeSessionsClosed:result.activeSessionsClosed,uniquePlayers:result.uniquePlayers,guilds:result.guilds}));
   return reply(200,{ok:true,...result});
  } catch(e) {
   console.error("Legacy activity import failed:",e.message);
   return reply(400,{error:"import_failed",message:e.message});
  }
 });
 server.listen(port,"0.0.0.0",()=>console.log("Temporary legacy activity import receiver listening on port",port));
 server.on("error",e=>console.error("Activity import receiver error:",e.message));
}
startLegacyImportReceiver();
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
const canUseActivity = interaction => admin(interaction) || hasClanRole(interaction.member, interaction.guild);
const activityAccessDenied = {
  content: "❌ Az aktivitásmérőt csak klántagok használhatják. Előbb csatlakozz egy klánhoz és kapd meg a klánrangot.",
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
    .setDescription("A panelt a klánranggal rendelkező tagok használhatják.\nA **Játékidő indítása** gombbal kezdd el a mérést, a **Játékidő lezárása** gombbal fejezd be.\n\n**Jelenleg aktív klántagok:**\n"+body)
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
  if (age >= 2 * 60 * 60 * 1000) {
   db.prepare("UPDATE sessions SET ended_at=? WHERE id=? AND ended_at IS NULL")
    .run(session.started_at + 2 * 60 * 60 * 1000, session.id);
   await refreshPanel(session.guild_id);
   continue;
  }
  if (age >= 115 * 60 * 1000 && !session.reminder_sent_at) {
   const setting = db.prepare("SELECT channel_id FROM settings WHERE guild_id=?").get(session.guild_id);
   const channelId = setting?.channel_id;
   if (channelId) {
    try {
     const channel = await client.channels.fetch(channelId);
     await channel.send({content:`⏰ <@${session.user_id}>! Hamarosan lejár a 2 órás aktivitási időszakod. Kérjük, a panelen indítsd újra a mérést, ha továbbra is játszol.`});
    } catch (e) { console.error("Reminder send failed:", e.message); }
   }
   db.prepare("UPDATE sessions SET reminder_sent_at=? WHERE id=?").run(now, session.id);
  }
 }
}
async function refreshPanel(guildId) {
  const setting = db.prepare("SELECT * FROM settings WHERE guild_id=?").get(guildId);
  if (!setting?.channel_id || !setting?.message_id) return;
  try {
    const channel = await client.channels.fetch(setting.channel_id);
    const message = await channel.messages.fetch(setting.message_id);
    await message.edit({embeds:[panelEmbed(guildId)], components:[panelRow()]});
  } catch (e) { console.error("Panel refresh failed:", e.message); }
}
const commands = [
 new SlashCommandBuilder().setName("aktivitás").setDescription("Saját összesített játékidőd"),
 new SlashCommandBuilder().setName("napi").setDescription("Mai aktivitásod"),
 new SlashCommandBuilder().setName("heti").setDescription("Heti aktivitásod"),
 new SlashCommandBuilder().setName("havi").setDescription("Havi aktivitásod"),
 new SlashCommandBuilder().setName("topaktivitás").setDescription("Heti aktivitási ranglista"),
  new SlashCommandBuilder().setName("topjatekosok").setDescription("Korábbi játékosok heti toplistája"),
  new SlashCommandBuilder().setName("topaktivitas").setDescription("Heti aktivitási ranglista"),
 new SlashCommandBuilder().setName("aktivitas-jatekos").setDescription("Egy játékos aktivitása")
   .addUserOption(o=>o.setName("jatekos").setDescription("A játékos").setRequired(true)),
 new SlashCommandBuilder().setName("aktivitas-panel").setDescription("Aktivitásmérő panel közzététele")
   .setDefaultMemberPermissions(0),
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
 setInterval(async()=>{ for(const g of client.guilds.cache.values()) await refreshPanel(g.id); await processReminders(); }, 60_000);
 for(const g of client.guilds.cache.values()) await refreshPanel(g.id);
});
client.on("interactionCreate", async interaction => {
 try {
  if (interaction.isButton() && ["activity_checkin","activity_checkout"].includes(interaction.customId)) {
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const guildId=interaction.guildId, userId=interaction.user.id, now=Date.now();
   if(interaction.customId==="activity_checkin"){
    const active = openSession(guildId,userId);
    if(active && now-active.started_at < 115*60*1000)
     return interaction.reply({content:"Már aktív a mérésed. A 2 órás időszak végéig ne indíts új mérést!",ephemeral:true});
    if(active) db.prepare("UPDATE sessions SET ended_at=? WHERE id=?").run(now,active.id);
    db.prepare("INSERT INTO sessions(guild_id,user_id,started_at) VALUES(?,?,?)").run(guildId,userId,now);
    await interaction.reply({content:active ? "🔄 Újraindítottam a 2 órás aktivitási időszakodat!" : "✅ Elindítottam a játékidőd mérését!",ephemeral:true});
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
  if(name==="aktivitás"||name==="napi"||name==="heti"||name==="havi"){
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const since=name==="napi"?dayStart():name==="heti"?weekStart():name==="havi"?monthStart():0;
   const period=name==="heti"?"week":"all";
   return interaction.reply({content:`📊 ${name==="aktivitás"?"Összesített":name==="napi"?"Mai":name==="heti"?"Heti":"Havi"} aktivitásod: **${fmt(sumFor(guildId,userId,since,now,period))}**`,ephemeral:true});
  }
  if(name==="topaktivitás"||name==="topaktivitas"||name==="topjatekosok"){
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const ids=db.prepare("SELECT DISTINCT user_id FROM sessions WHERE guild_id=?").all(guildId).map(x=>x.user_id);
   const ranked=ids.map(id=>({id,time:sumFor(guildId,id,weekStart(),now,"week")}))
    .filter(x=>x.time>0).sort((a,b)=>b.time-a.time).slice(0,10);
   const desc=ranked.length?ranked.map((x,i)=>`**${i+1}.** <@${x.id}> — ${fmt(x.time)}`).join("\n"):"Ezen a héten még nincs rögzített aktivitás.";
   return interaction.reply({embeds:[new EmbedBuilder().setColor(0xD4AF37).setTitle("🏆 ROB RUN HUNGARY | TOP JÁTÉKOSOK").setDescription("**A hét legtöbbet játszó 10 játékosa**\n━━━━━━━━━━━━━━━━━━\n"+desc).setFooter({text:"Heti ranglista • A korábban rögzített játékosokat is tartalmazza"})],ephemeral:false});
  }
  if(name==="aktivitas-jatekos"){
   if(!canUseActivity(interaction)) return interaction.reply(activityAccessDenied);
   const target=interaction.options.getUser("jatekos");
   const targetMember=await interaction.guild.members.fetch(target.id).catch(()=>null);
   if(!targetMember || (!hasClanRole(targetMember)&&!admin(interaction))) return interaction.reply({content:"Csak klántag aktivitását kérheted le.",ephemeral:true});
   return interaction.reply({content:`📊 <@${target.id}> heti aktivitása: **${fmt(sumFor(guildId,target.id,weekStart(),now,"week"))}**\nHavi aktivitása: **${fmt(sumFor(guildId,target.id,monthStart(),now,"all"))}**\nÖsszesen: **${fmt(sumFor(guildId,target.id,0,now,"all"))}**`,ephemeral:true});
  }
  if(name==="aktivitas-panel"){
   const msg=await interaction.channel.send({embeds:[panelEmbed(guildId)],components:[panelRow()]});
   db.prepare("INSERT INTO settings(guild_id,channel_id,message_id) VALUES(?,?,?) ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id,message_id=excluded.message_id")
    .run(guildId,interaction.channelId,msg.id);
   return interaction.reply({content:"✅ Az aktivitásmérő panel kikerült.",ephemeral:true});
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
