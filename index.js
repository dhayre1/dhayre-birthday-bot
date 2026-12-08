require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const {
  Client,
  Events,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  AttachmentBuilder,
  ChannelType,
} = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const PORT = process.env.PORT || 8080;
const BACKUP_CHANNEL_ID = process.env.BACKUP_CHANNEL_ID || '';
const DATA_FILE = path.join(__dirname, 'birthdays.json');

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const VERIFICATION_MODES = {
  none: 'Off (Instant Save)',
  lock_once: 'One-Time Lock (Set Once & Lock)',
  role_gate: 'Role Gate (Require Verified Role)',
  mod_approval: 'Mod Approval (Approve/Reject Buttons)',
};

const DEFAULT_GUILD_CONFIG = {
  channelId: null,
  roleId: null,
  pingRoleId: null,
  timezone: 'Asia/Kolkata',
  wishHour: 0,
  verificationMode: 'lock_once',
  verifyChannelId: null,
  requiredRoleId: null,
  lockAfterVerify: true,
  embedTitle: '🎉 Happy Birthday, {user}!',
  embedMessage: 'Wishing a massive Happy Birthday to {mention}! 🎂✨\nHope your day in **{server}** is filled with good vibes and cake! 🥳',
  embedColor: '#FF4D6D',
  bannerUrl: '',
  footerText: '🎈 {server} Birthday Bot',
  dmEnabled: true,
  dmMessage: '🎉 Happy Birthday, **{user}**! Everyone in **{server}** is wishing you an amazing year ahead! 🎂✨',
  activeRoleHolders: {},
};

let store = { guilds: {} };
let backupTimer = null;
let lastBackupMessageId = null;

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function getDaysInMonth(month, year = 2024) {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] || 31;
}

function isValidDate(day, month) {
  return month >= 1 && month <= 12 && day >= 1 && day <= getDaysInMonth(month, 2024);
}

function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function isValidHexColor(hex) {
  return /^#?[0-9A-Fa-f]{6}$/.test(hex);
}

function normalizeHexColor(hex) {
  return hex.startsWith('#') ? hex.toUpperCase() : `#${hex.toUpperCase()}`;
}

function formatMonthDay(month, day) {
  return `${MONTHS[month - 1]} ${day}`;
}

function getNowInTimezone(tz = 'Asia/Kolkata') {
  const safeTz = isValidTimezone(tz) ? tz : 'Asia/Kolkata';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
  };
}

function dateKey(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isBirthdayToday(bday, now) {
  if (bday.month === 2 && bday.day === 29 && !isLeapYear(now.year)) {
    return now.month === 2 && now.day === 28;
  }
  return bday.month === now.month && bday.day === now.day;
}

function getDaysUntilBirthday(bday, now) {
  const todayUtc = Date.UTC(now.year, now.month - 1, now.day);
  let targetYear = now.year;
  let targetDay = bday.day;
  if (bday.month === 2 && targetDay === 29 && !isLeapYear(targetYear)) targetDay = 28;
  let nextUtc = Date.UTC(targetYear, bday.month - 1, targetDay);
  if (nextUtc < todayUtc) {
    targetYear += 1;
    targetDay = bday.day;
    if (bday.month === 2 && targetDay === 29 && !isLeapYear(targetYear)) targetDay = 28;
    nextUtc = Date.UTC(targetYear, bday.month - 1, targetDay);
  }
  return Math.round((nextUtc - todayUtc) / (1000 * 60 * 60 * 24));
}

function getGuildData(guildId) {
  if (!store.guilds[guildId]) {
    store.guilds[guildId] = {
      config: { ...DEFAULT_GUILD_CONFIG, activeRoleHolders: {} },
      birthdays: {},
      pendingVerifications: {},
    };
  } else {
    store.guilds[guildId].config = {
      ...DEFAULT_GUILD_CONFIG,
      ...store.guilds[guildId].config,
      activeRoleHolders: store.guilds[guildId].config.activeRoleHolders || {},
    };
    store.guilds[guildId].birthdays = store.guilds[guildId].birthdays || {};
    store.guilds[guildId].pendingVerifications = store.guilds[guildId].pendingVerifications || {};
  }
  return store.guilds[guildId];
}

function formatTemplate(template, vars) {
  return template
    .replace(/\{user\}/gi, vars.username)
    .replace(/\{mention\}/gi, vars.mention)
    .replace(/\{server\}/gi, vars.server);
}

function buildBirthdayEmbed(guild, member, config) {
  const vars = {
    username: member.displayName || member.user.username,
    mention: `<@${member.id}>`,
    server: guild.name,
  };
  const embed = new EmbedBuilder()
    .setColor(config.embedColor || '#FF4D6D')
    .setTitle(formatTemplate(config.embedTitle, vars))
    .setDescription(formatTemplate(config.embedMessage, vars))
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setFooter({ text: formatTemplate(config.footerText, vars) })
    .setTimestamp();
  if (config.bannerUrl && /^https?:\/\//i.test(config.bannerUrl)) {
    embed.setImage(config.bannerUrl);
  }
  return { embed, vars };
}

function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.guilds) store = parsed;
    }
  } catch (err) {
    console.error('[Storage] Failed to load birthdays.json:', err.message);
  }
}

async function restoreFromDiscordBackup(client) {
  if (!BACKUP_CHANNEL_ID) return;
  try {
    const channel = await client.channels.fetch(BACKUP_CHANNEL_ID);
    if (!channel || !channel.isTextBased()) return;
    const messages = await channel.messages.fetch({ limit: 10 });
    const backupMsg = messages.find(
      (m) => m.author.id === client.user.id && m.attachments.some((a) => a.name === 'birthdays-backup.json')
    );
    if (!backupMsg) return;
    const attachment = backupMsg.attachments.find((a) => a.name === 'birthdays-backup.json');
    const res = await fetch(attachment.url);
    if (!res.ok) return;
    const parsed = await res.json();
    if (parsed && typeof parsed === 'object' && parsed.guilds) {
      store = parsed;
      lastBackupMessageId = backupMsg.id;
      fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
    }
  } catch (err) {
    console.error('[Backup] Restore failed:', err.message);
  }
}

function saveData(client) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (err) {
    console.error('[Storage] Save failed:', err.message);
  }
  if (!BACKUP_CHANNEL_ID || !client || !client.isReady()) return;
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = setTimeout(async () => {
    try {
      const channel = await client.channels.fetch(BACKUP_CHANNEL_ID);
      if (!channel || !channel.isTextBased()) return;
      const file = new AttachmentBuilder(Buffer.from(JSON.stringify(store, null, 2), 'utf8'), { name: 'birthdays-backup.json' });
      const newMsg = await channel.send({ content: `🎂 Auto-backup saved <t:${Math.floor(Date.now() / 1000)}:R>`, files: [file] });
      if (lastBackupMessageId) {
        const oldMsg = await channel.messages.fetch(lastBackupMessageId).catch(() => null);
        if (oldMsg) await oldMsg.delete().catch(() => null);
      }
      lastBackupMessageId = newMsg.id;
    } catch (err) {
      console.error('[Backup] Sync failed:', err.message);
    }
  }, 3000);
}

const commands = [
  new SlashCommandBuilder()
    .setName('birthday')
    .setDescription('Set, view, and manage birthdays')
    .addSubcommandGroup((group) =>
      group
        .setName('set')
        .setDescription('Set your birthday date or timezone')
        .addSubcommand((sub) =>
          sub
            .setName('date')
            .setDescription('Sets or updates your birthday.')
            .addIntegerOption((o) => o.setName('day').setDescription('Day of the month (1-31)').setRequired(true).setMinValue(1).setMaxValue(31))
            .addIntegerOption((o) => o.setName('month').setDescription('Month of your birthday').setRequired(true).addChoices(...MONTHS.map((name, idx) => ({ name, value: idx + 1 }))))
            .addStringOption((o) => o.setName('zone').setDescription('Optional timezone (e.g., Asia/Kolkata)').setRequired(false))
            .addAttachmentOption((o) => o.setName('proof').setDescription('Optional proof image for Mod Approval').setRequired(false))
        )
        .addSubcommand((sub) =>
          sub
            .setName('timezone')
            .setDescription('Sets your timezone so your birthday is recognized on time.')
            .addStringOption((o) => o.setName('zone').setDescription('IANA timezone (e.g., Asia/Kolkata)').setRequired(true))
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('get')
        .setDescription("Gets a user's birthday.")
        .addUserOption((o) => o.setName('user').setDescription('User to check').setRequired(false))
    )
    .addSubcommand((sub) => sub.setName('remove').setDescription('Removes your saved birthday or pending request.'))
    .addSubcommand((sub) => sub.setName('upcoming').setDescription('Shows the next 10 upcoming birthdays.'))
    .addSubcommand((sub) => sub.setName('list').setDescription('Lists all saved birthdays.')),

  new SlashCommandBuilder()
    .setName('bday-admin')
    .setDescription('Admin controls for Birthday Bot setup, customization, and verification')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Configure channel, roles, timezone, wish hour, and verification')
        .addChannelOption((o) => o.setName('channel').setDescription('Channel for birthday wishes').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(false))
        .addRoleOption((o) => o.setName('birthday_role').setDescription("Temporary role given on a member's birthday").setRequired(false))
        .addRoleOption((o) => o.setName('ping_role').setDescription('Role to ping with wishes').setRequired(false))
        .addStringOption((o) => o.setName('timezone').setDescription('Default server timezone (default: Asia/Kolkata)').setRequired(false))
        .addIntegerOption((o) => o.setName('wish_hour').setDescription('Wish hour in 24h format (0 = 12 AM)').setMinValue(0).setMaxValue(23).setRequired(false))
        .addStringOption((o) =>
          o.setName('verification_mode').setDescription('Verification method').addChoices(
            { name: 'Mod Approval (Approve/Reject Buttons)', value: 'mod_approval' },
            { name: 'Role Gate (Require Verified Role)', value: 'role_gate' },
            { name: 'One-Time Lock (Set Once & Lock)', value: 'lock_once' },
            { name: 'Off (Instant Save)', value: 'none' }
          ).setRequired(false)
        )
        .addChannelOption((o) => o.setName('verify_channel').setDescription('Mod channel for Approve/Reject requests').addChannelTypes(ChannelType.GuildText).setRequired(false))
        .addRoleOption((o) => o.setName('required_role').setDescription('Role required for Role Gate mode').setRequired(false))
        .addBooleanOption((o) => o.setName('lock_after_verify').setDescription('Lock birthday after verification').setRequired(false))
    )
    .addSubcommand((sub) =>
      sub
        .setName('customize')
        .setDescription('Customize title, message, color, banner GIF, footer, and DM')
        .addStringOption((o) => o.setName('title').setDescription('Embed title ({user}, {server})').setRequired(false))
        .addStringOption((o) => o.setName('message').setDescription('Wish message ({user}, {mention}, {server})').setRequired(false))
        .addStringOption((o) => o.setName('color').setDescription('Hex color (e.g., #FF4D6D)').setRequired(false))
        .addStringOption((o) => o.setName('banner_url').setDescription('Banner image/GIF URL (or "none")').setRequired(false))
        .addStringOption((o) => o.setName('footer').setDescription('Footer text ({server}, {user})').setRequired(false))
        .addBooleanOption((o) => o.setName('dm_enabled').setDescription('Send private Birthday DM?').setRequired(false))
        .addStringOption((o) => o.setName('dm_message').setDescription('Custom DM text ({user}, {server})').setRequired(false))
    )
    .addSubcommand((sub) =>
      sub.setName('test').setDescription('Preview your birthday card').addUserOption((o) => o.setName('member').setDescription('Member to preview').setRequired(false))
    )
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription("Set and verify any member's birthday")
        .addUserOption((o) => o.setName('member').setDescription('Target member').setRequired(true))
        .addIntegerOption((o) => o.setName('day').setDescription('Day (1-31)').setRequired(true).setMinValue(1).setMaxValue(31))
        .addIntegerOption((o) => o.setName('month').setDescription('Month').setRequired(true).addChoices(...MONTHS.map((name, idx) => ({ name, value: idx + 1 }))))
        .addStringOption((o) => o.setName('zone').setDescription('Optional timezone').setRequired(false))
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription("Remove a member's birthday").addUserOption((o) => o.setName('member').setDescription('Target member').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub.setName('unlock').setDescription("Unlock a member's locked birthday").addUserOption((o) => o.setName('member').setDescription('Target member').setRequired(true))
    )
    .addSubcommand((sub) => sub.setName('export').setDescription("Export this server's birthdays as JSON")),
].map((cmd) => cmd.toJSON());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

async function registerSlashCommands() {
  if (!TOKEN || !CLIENT_ID) return;
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
  console.log(`[Commands] Registered ${commands.length} root commands.`);
}

async function runBirthdayCheck() {
  let dirty = false;
  for (const [guildId, data] of Object.entries(store.guilds)) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    const config = data.config;

    if (config.roleId && config.activeRoleHolders) {
      for (const [userId, assignedDate] of Object.entries(config.activeRoleHolders)) {
        const userNow = getNowInTimezone(data.birthdays[userId]?.timezone || config.timezone);
        if (assignedDate !== dateKey(userNow.year, userNow.month, userNow.day)) {
          const member = await guild.members.fetch(userId).catch(() => null);
          if (member && member.roles.cache.has(config.roleId)) {
            await member.roles.remove(config.roleId).catch(() => null);
          }
          delete config.activeRoleHolders[userId];
          dirty = true;
        }
      }
    }

    const channel = config.channelId ? await guild.channels.fetch(config.channelId).catch(() => null) : null;
    for (const [userId, bday] of Object.entries(data.birthdays)) {
      const now = getNowInTimezone(bday.timezone || config.timezone);
      if (now.hour < config.wishHour || !isBirthdayToday(bday, now) || bday.lastWishedYear === now.year) continue;
      const member = await guild.members.fetch(userId).catch(() => null);
      if (!member) continue;

      const { embed, vars } = buildBirthdayEmbed(guild, member, config);
      const todayStr = dateKey(now.year, now.month, now.day);

      if (channel && channel.isTextBased()) {
        const pingText = config.pingRoleId
          ? config.pingRoleId === guild.id
            ? `@everyone 🎉 Happy Birthday <@${member.id}>!`
            : `<@&${config.pingRoleId}> 🎉 Happy Birthday <@${member.id}>!`
          : `🎉 Happy Birthday <@${member.id}>!`;
        await channel.send({ content: pingText, embeds: [embed] }).catch(() => null);
      }
      if (config.roleId) {
        await member.roles.add(config.roleId).catch(() => null);
        config.activeRoleHolders[userId] = todayStr;
      }
      if (config.dmEnabled && config.dmMessage) {
        await member.send(formatTemplate(config.dmMessage, vars)).catch(() => null);
      }
      bday.lastWishedYear = now.year;
      dirty = true;
    }
  }
  if (dirty) saveData(client);
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.guild) return;
  const guildId = interaction.guild.id;
  const guildData = getGuildData(guildId);
  const { config, birthdays, pendingVerifications } = guildData;

  if (interaction.isButton()) {
    const [action, targetUserId] = interaction.customId.split(':');
    if (action !== 'bday_approve' && action !== 'bday_reject') return;
    const isMod =
      interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
      interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
    if (!isMod) return interaction.reply({ content: '❌ Only moderators or admins can review verifications.', ephemeral: true });

    const pending = pendingVerifications[targetUserId];
    if (!pending) return interaction.reply({ content: 'ℹ️ This request was already handled.', ephemeral: true });

    const dateStr = formatMonthDay(pending.month, pending.day);
    const targetMember = await interaction.guild.members.fetch(targetUserId).catch(() => null);

    if (action === 'bday_approve') {
      birthdays[targetUserId] = {
        day: pending.day,
        month: pending.month,
        timezone: pending.timezone || birthdays[targetUserId]?.timezone || null,
        lastWishedYear: birthdays[targetUserId]?.lastWishedYear || null,
        verified: true,
        locked: config.lockAfterVerify,
        verifiedBy: interaction.user.id,
      };
      delete pendingVerifications[targetUserId];
      saveData(client);
      const approvedEmbed = EmbedBuilder.from(interaction.message.embeds[0]).setColor('#2ECC71').setFooter({ text: `✅ Approved by ${interaction.user.tag}` }).setTimestamp();
      await interaction.update({ embeds: [approvedEmbed], components: [] });
      if (targetMember) await targetMember.send(`✅ Your birthday (**${dateStr}**) in **${interaction.guild.name}** has been verified! 🎂`).catch(() => null);
      return;
    }

    delete pendingVerifications[targetUserId];
    saveData(client);
    const rejectedEmbed = EmbedBuilder.from(interaction.message.embeds[0]).setColor('#E74C3C').setFooter({ text: `❌ Rejected by ${interaction.user.tag}` }).setTimestamp();
    await interaction.update({ embeds: [rejectedEmbed], components: [] });
    if (targetMember) await targetMember.send(`❌ Your birthday request (**${dateStr}**) in **${interaction.guild.name}** was not approved.`).catch(() => null);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'birthday') {
      const group = interaction.options.getSubcommandGroup(false);
      const sub = interaction.options.getSubcommand();

      if (group === 'set' && sub === 'date') {
        const day = interaction.options.getInteger('day');
        const month = interaction.options.getInteger('month');
        const zone = interaction.options.getString('zone');
        const proof = interaction.options.getAttachment('proof');

        if (!isValidDate(day, month)) return interaction.reply({ content: `❌ **${formatMonthDay(month, day)}** is not a valid date.`, ephemeral: true });
        if (zone && !isValidTimezone(zone)) return interaction.reply({ content: '❌ Unknown time zone name. Try `Asia/Kolkata`, `UTC`, or `America/New_York`.', ephemeral: true });

        const existing = birthdays[interaction.user.id];
        if (existing && existing.locked) return interaction.reply({ content: '🔒 Your birthday is verified and locked. Ask an admin to unlock or update it.', ephemeral: true });

        const formatted = formatMonthDay(month, day);
        const resolvedZone = zone || existing?.timezone || null;
        const tzTip = !resolvedZone ? '\nTip: The `/birthday set timezone` command can help ensure your birthday gets recognized on time.' : '';

        if (config.verificationMode === 'role_gate') {
          if (!config.requiredRoleId) return interaction.reply({ content: '⚠️ Ask an admin to set `required_role` in `/bday-admin setup`.', ephemeral: true });
          if (!interaction.member.roles.cache.has(config.requiredRoleId)) return interaction.reply({ content: `🔒 You need the <@&${config.requiredRoleId}> role to set your birthday.`, ephemeral: true });
          birthdays[interaction.user.id] = { day, month, timezone: resolvedZone, lastWishedYear: existing?.lastWishedYear || null, verified: true, locked: config.lockAfterVerify };
          saveData(client);
          return interaction.reply({ content: `✅ Your birthday has been verified and set to **${formatted}**.${tzTip}` });
        }

        if (config.verificationMode === 'mod_approval') {
          if (!config.verifyChannelId) return interaction.reply({ content: '⚠️ Ask an admin to set `verify_channel` in `/bday-admin setup`.', ephemeral: true });
          const verifyChannel = await interaction.guild.channels.fetch(config.verifyChannelId).catch(() => null);
          if (!verifyChannel || !verifyChannel.isTextBased()) return interaction.reply({ content: '⚠️ Verification channel not accessible.', ephemeral: true });

          pendingVerifications[interaction.user.id] = { day, month, timezone: resolvedZone, proofUrl: proof ? proof.url : null, requestedAt: Date.now() };
          saveData(client);

          const verifyEmbed = new EmbedBuilder()
            .setColor('#F39C12')
            .setTitle('🛡️ Birthday Verification Request')
            .setThumbnail(interaction.user.displayAvatarURL({ size: 256 }))
            .addFields(
              { name: 'Member', value: `<@${interaction.user.id}> (${interaction.user.tag})`, inline: true },
              { name: 'Requested Date', value: `🎂 **${formatted}**`, inline: true }
            )
            .setFooter({ text: 'Tap Approve or Reject below' })
            .setTimestamp();
          if (proof && proof.contentType?.startsWith('image/')) verifyEmbed.setImage(proof.url);
          else if (proof) verifyEmbed.addFields({ name: 'Proof', value: `[View Attachment](${proof.url})` });

          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`bday_approve:${interaction.user.id}`).setLabel('Approve').setEmoji('✅').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`bday_reject:${interaction.user.id}`).setLabel('Reject').setEmoji('❌').setStyle(ButtonStyle.Danger)
          );
          await verifyChannel.send({ embeds: [verifyEmbed], components: [row] });
          return interaction.reply({ content: `📩 Your birthday (**${formatted}**) was sent for moderator verification!`, ephemeral: true });
        }

        const shouldLock = config.verificationMode === 'lock_once';
        birthdays[interaction.user.id] = { day, month, timezone: resolvedZone, lastWishedYear: existing?.lastWishedYear || null, verified: true, locked: shouldLock };
        saveData(client);
        return interaction.reply({ content: `✅ Your birthday has been set to **${formatted}**.${shouldLock ? ' 🔒' : ''}${tzTip}` });
      }

      if (group === 'set' && sub === 'timezone') {
        const zone = interaction.options.getString('zone');
        if (!isValidTimezone(zone)) return interaction.reply({ content: '❌ Unknown time zone name. Try `Asia/Kolkata`, `UTC`, or `America/New_York`.', ephemeral: true });
        if (birthdays[interaction.user.id]) {
          birthdays[interaction.user.id].timezone = zone;
          saveData(client);
          return interaction.reply({ content: `✅ Your timezone has been set to **${zone}**.` });
        }
        if (pendingVerifications[interaction.user.id]) {
          pendingVerifications[interaction.user.id].timezone = zone;
          saveData(client);
          return interaction.reply({ content: `✅ Updated timezone on your pending request to **${zone}**.`, ephemeral: true });
        }
        return interaction.reply({ content: 'ℹ️ Set your birthday first using `/birthday set date`.', ephemeral: true });
      }

      if (sub === 'get') {
        const targetUser = interaction.options.getUser('user') || interaction.user;
        const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
        const displayName = targetMember?.displayName || targetUser.username;
        const bday = birthdays[targetUser.id];
        if (!bday) {
          return interaction.reply({
            content: pendingVerifications[targetUser.id]
              ? `⏳ **${displayName}** (${targetUser.username}) has a birthday pending verification.`
              : `ℹ️ **${displayName}** hasn't set a birthday yet.`,
          });
        }
        return interaction.reply({ content: `**${displayName}** (${targetUser.username}): ${formatMonthDay(bday.month, bday.day)}` });
      }

      if (sub === 'remove') {
        if (pendingVerifications[interaction.user.id]) {
          delete pendingVerifications[interaction.user.id];
          saveData(client);
          return interaction.reply({ content: '🗑️ Pending birthday request cancelled.', ephemeral: true });
        }
        if (!birthdays[interaction.user.id]) return interaction.reply({ content: "ℹ️ You don't have a birthday saved.", ephemeral: true });
        if (birthdays[interaction.user.id].locked) return interaction.reply({ content: '🔒 Your birthday is locked. Ask an admin to unlock or remove it.', ephemeral: true });
        delete birthdays[interaction.user.id];
        saveData(client);
        return interaction.reply({ content: '🗑️ Your birthday has been removed.', ephemeral: true });
      }

      if (sub === 'upcoming') {
        const entries = Object.entries(birthdays);
        if (!entries.length) return interaction.reply({ content: 'ℹ️ No birthdays saved yet!' });
        const now = getNowInTimezone(config.timezone);
        const lines = entries
          .map(([uid, bday]) => ({ uid, bday, daysLeft: getDaysUntilBirthday(bday, now) }))
          .sort((a, b) => a.daysLeft - b.daysLeft)
          .slice(0, 10)
          .map((it, i) => `**${i + 1}.** <@${it.uid}> — ${formatMonthDay(it.bday.month, it.bday.day)} (${it.daysLeft === 0 ? '🎉 **TODAY!**' : `in **${it.daysLeft}d**`})`);
        return interaction.reply({ embeds: [new EmbedBuilder().setColor(config.embedColor).setTitle(`🎈 Upcoming Birthdays in ${interaction.guild.name}`).setDescription(lines.join('\n')).setFooter({ text: `Timezone: ${config.timezone}` })] });
      }

      if (sub === 'list') {
        const entries = Object.entries(birthdays);
        if (!entries.length) return interaction.reply({ content: 'ℹ️ No birthdays saved yet!' });
        const sorted = entries.sort(([, a], [, b]) => a.month - b.month || a.day - b.day);
        const lines = sorted.map(([uid, b]) => `• **${formatMonthDay(b.month, b.day)}** — <@${uid}>${b.locked ? ' 🔒' : ''}`);
        return interaction.reply({ embeds: [new EmbedBuilder().setColor(config.embedColor).setTitle(`📅 All Birthdays (${sorted.length})`).setDescription(lines.slice(0, 40).join('\n'))] });
      }
    }

    if (interaction.commandName === 'bday-admin') {
      const sub = interaction.options.getSubcommand();
      if (sub === 'setup') {
        const channel = interaction.options.getChannel('channel');
        const role = interaction.options.getRole('birthday_role');
        const pingRole = interaction.options.getRole('ping_role');
        const timezone = interaction.options.getString('timezone');
        const wishHour = interaction.options.getInteger('wish_hour');
        const verificationMode = interaction.options.getString('verification_mode');
        const verifyChannel = interaction.options.getChannel('verify_channel');
        const requiredRole = interaction.options.getRole('required_role');
        const lockAfterVerify = interaction.options.getBoolean('lock_after_verify');

        if (timezone) {
          if (!isValidTimezone(timezone)) return interaction.reply({ content: `❌ Invalid timezone \`${timezone}\`.`, ephemeral: true });
          config.timezone = timezone;
        }
        if (channel) config.channelId = channel.id;
        if (role) config.roleId = role.id;
        if (pingRole) config.pingRoleId = pingRole.id;
        if (wishHour !== null) config.wishHour = wishHour;
        if (verifyChannel) {
          config.verifyChannelId = verifyChannel.id;
          if (!verificationMode) config.verificationMode = 'mod_approval';
        }
        if (requiredRole) {
          config.requiredRoleId = requiredRole.id;
          if (!verificationMode && !verifyChannel) config.verificationMode = 'role_gate';
        }
        if (verificationMode) config.verificationMode = verificationMode;
        if (lockAfterVerify !== null) config.lockAfterVerify = lockAfterVerify;
        saveData(client);

        const summary = [
          `📢 **Channel:** ${config.channelId ? `<#${config.channelId}>` : 'Not set'}`,
          `👑 **Birthday Role:** ${config.roleId ? `<@&${config.roleId}>` : 'None'}`,
          `🔔 **Ping Role:** ${config.pingRoleId ? (config.pingRoleId === guildId ? '@everyone' : `<@&${config.pingRoleId}>`) : 'None'}`,
          `🌍 **Timezone:** \`${config.timezone}\` | ⏰ **Wish Hour:** \`${String(config.wishHour).padStart(2, '0')}:00\``,
          `🛡️ **Verification:** ${VERIFICATION_MODES[config.verificationMode]}`,
          `📥 **Verify Channel:** ${config.verifyChannelId ? `<#${config.verifyChannelId}>` : 'Not set'} | 🎫 **Required Role:** ${config.requiredRoleId ? `<@&${config.requiredRoleId}>` : 'None'}`,
          `🔒 **Lock After Verify:** ${config.lockAfterVerify ? 'Yes' : 'No'}`,
        ].join('\n');
        return interaction.reply({ embeds: [new EmbedBuilder().setColor('#2ECC71').setTitle('✅ Birthday Bot Settings Updated').setDescription(summary)], ephemeral: true });
      }

      if (sub === 'customize') {
        const title = interaction.options.getString('title');
        const message = interaction.options.getString('message');
        const color = interaction.options.getString('color');
        const bannerUrl = interaction.options.getString('banner_url');
        const footer = interaction.options.getString('footer');
        const dmEnabled = interaction.options.getBoolean('dm_enabled');
        const dmMessage = interaction.options.getString('dm_message');

        if (color) {
          if (!isValidHexColor(color)) return interaction.reply({ content: '❌ Invalid hex color (use `#FF4D6D`).', ephemeral: true });
          config.embedColor = normalizeHexColor(color);
        }
        if (title) config.embedTitle = title;
        if (message) config.embedMessage = message;
        if (footer) config.footerText = footer;
        if (dmEnabled !== null) config.dmEnabled = dmEnabled;
        if (dmMessage) config.dmMessage = dmMessage;
        if (bannerUrl) {
          if (bannerUrl.toLowerCase() === 'none') config.bannerUrl = '';
          else if (/^https?:\/\//i.test(bannerUrl)) config.bannerUrl = bannerUrl;
          else return interaction.reply({ content: '❌ Banner URL must start with `https://` or be `none`.', ephemeral: true });
        }
        saveData(client);
        return interaction.reply({ content: '🎨 Styling saved! Run `/bday-admin test` to preview.', ephemeral: true });
      }

      if (sub === 'test') {
        const targetUser = interaction.options.getUser('member') || interaction.user;
        const member = await interaction.guild.members.fetch(targetUser.id);
        const { embed } = buildBirthdayEmbed(interaction.guild, member, config);
        return interaction.reply({ content: '🧪 **Birthday Card Preview:**', embeds: [embed] });
      }

      if (sub === 'set') {
        const target = interaction.options.getUser('member');
        const day = interaction.options.getInteger('day');
        const month = interaction.options.getInteger('month');
        const zone = interaction.options.getString('zone');
        if (!isValidDate(day, month)) return interaction.reply({ content: '❌ Invalid date.', ephemeral: true });
        if (zone && !isValidTimezone(zone)) return interaction.reply({ content: '❌ Unknown timezone.', ephemeral: true });
        birthdays[target.id] = { day, month, timezone: zone || birthdays[target.id]?.timezone || null, lastWishedYear: birthdays[target.id]?.lastWishedYear || null, verified: true, locked: config.lockAfterVerify, verifiedBy: interaction.user.id };
        delete pendingVerifications[target.id];
        saveData(client);
        return interaction.reply({ content: `✅ Set & verified <@${target.id}>'s birthday to **${formatMonthDay(month, day)}**.`, ephemeral: true });
      }

      if (sub === 'remove') {
        const target = interaction.options.getUser('member');
        delete birthdays[target.id];
        delete pendingVerifications[target.id];
        saveData(client);
        return interaction.reply({ content: `🗑️ Removed <@${target.id}>'s birthday.`, ephemeral: true });
      }

      if (sub === 'unlock') {
        const target = interaction.options.getUser('member');
        if (!birthdays[target.id]) return interaction.reply({ content: `ℹ️ <@${target.id}> has no saved birthday.`, ephemeral: true });
        birthdays[target.id].locked = false;
        saveData(client);
        return interaction.reply({ content: `🔓 Unlocked <@${target.id}>'s birthday.`, ephemeral: true });
      }

      if (sub === 'export') {
        const file = new AttachmentBuilder(Buffer.from(JSON.stringify(guildData, null, 2), 'utf8'), { name: `birthdays-${guildId}.json` });
        return interaction.reply({ content: "📦 Server birthday backup:", files: [file], ephemeral: true });
      }
    }
  } catch (err) {
    console.error('[Command Error]', err);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Something went wrong.', ephemeral: true }).catch(() => null);
    }
  }
});

const app = express();
app.get('/', (_req, res) => res.json({ status: 'ok', bot: client.user ? client.user.tag : 'starting', guilds: client.guilds.cache.size }));
app.get('/health', (_req, res) => res.status(200).json({ status: 'healthy' }));
app.listen(PORT, () => console.log(`[Web] Listening on port ${PORT}`));

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Bot] Logged in as ${readyClient.user.tag}`);
  loadLocalData();
  await restoreFromDiscordBackup(readyClient);
  await registerSlashCommands();
  await runBirthdayCheck();
  setInterval(runBirthdayCheck, 60 * 1000);
});

if (!TOKEN) console.error('[Fatal] DISCORD_TOKEN is not set!');
else client.login(TOKEN);
