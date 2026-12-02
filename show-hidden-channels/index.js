({__plugin:null,__load(){if(this.__plugin)return this.__plugin;this.__plugin=(function () {
'use strict';
const locales = unbound.i18n.createLocales({"HIDE_UNREADS":"Hide unreads for hidden channels","HIDE_UNREADS_SUBTITLE":"Hidden channels never appear as unread and never raise the unread bar."});
const messages = locales.messages;
locales.format;
const useMessages = locales.useMessages;const predicates = {};
let actions = {};
const defined = unbound.storage.define({
	"kind": "settings",
	"properties": { "hideUnreads": {
		"kind": "boolean",
		"displayAs": "switch",
		"title": "HIDE_UNREADS",
		"subtitle": "HIDE_UNREADS_SUBTITLE",
		"default": true
	} }
});
const settings = defined.values;
defined.useSetting;
defined.reset;
function SettingsPanel() {
	return React.createElement(unbound.ui.SchemaPanel, {
		settings: defined,
		messages,
		useMessages,
		predicates,
		actions,
		pluginId: addon.id
	});
}/**
 * ShowHiddenChannels for Unbound — a full port of Vencord's plugin of the
 * same name (original: Copyright (c) 2022 Vendicated and contributors, GPL-3.0).
 *
 * What it does, mirroring the Vencord original:
 *  1. Hidden guild channels (ones you lack the View Channel permission for)
 *     are rendered in the channel list at the same level as normal channels.
 *     On mobile the list asks PermissionStore.can(VIEW_CHANNEL, channel)
 *     before drawing a channel, so that one question is answered "yes".
 *  2. Opening a hidden channel shows a lock screen (channel type, and every
 *     piece of metadata the client still has: name/topic when present,
 *     slowmode, bitrate, region, video quality, forum defaults, and the
 *     roles/users the channel's permission overwrites grant access to)
 *     instead of trying to open the channel.
 *  3. Hidden voice/stage channels are never joined; the lock screen shows
 *     instead, like the original.
 *  4. Hidden channels never count as unread (the original removes them from
 *     the unread boxes; here ReadStateStore.hasUnread answers "no").
 *
 * Hard limits, same as the original: the server sends no messages for
 * channels you cannot view, and channels the client never received cannot
 * appear at all. This only changes what your own client displays.
 */ // Discord permission bits. Permissions are BigInt on current builds and were
// plain numbers on older ones, so comparisons accept both forms.
var VIEW_CHANNEL = 1024n; // 1 << 10
var CONNECT = 1048576n; // 1 << 20
var ADMINISTRATOR = 8n; // 1 << 3
var CHANNEL_TYPE_NAMES = {
    0: 'text',
    5: 'announcement',
    15: 'forum',
    2: 'voice',
    13: 'stage'
};
var FORUM_LAYOUT_NAMES = {
    0: 'Not set',
    1: 'List view',
    2: 'Gallery view'
};
var SORT_ORDER_NAMES = {
    0: 'Latest activity',
    1: 'Creation date'
};
var VIDEO_QUALITY_NAMES = {
    1: 'Automatic',
    2: '720p'
};
var REQUIRE_TAG_FLAG = 16; // ChannelFlags.REQUIRE_TAG = 1 << 4
function bits(value) {
    try {
        return BigInt(value ?? 0);
    } catch (unused) {
        return 0n;
    }
}
function isPermission(value, bit) {
    return value === bit || value === Number(bit);
}
function formatDuration(amount, unit) {
    // A small stand-in for Vencord's formatDurationVerbose.
    if (unit === 'seconds') {
        if (amount % 3600 === 0) return `${amount / 3600} hour${amount === 3600 ? '' : 's'}`;
        if (amount % 60 === 0) return `${amount / 60} minute${amount === 60 ? '' : 's'}`;
        return `${amount} second${amount === 1 ? '' : 's'}`;
    }
    if (amount % 1440 === 0) return `${amount / 1440} day${amount === 1440 ? '' : 's'}`;
    if (amount % 60 === 0) return `${amount / 60} hour${amount === 60 ? '' : 's'}`;
    return `${amount} minute${amount === 1 ? '' : 's'}`;
}
// ---------------------------------------------------------------------------
// Store / module resolution. Everything is looked up defensively: if a build
// of Discord does not expose something under the expected name, that feature
// quietly disables itself instead of crashing the plugin.
// ---------------------------------------------------------------------------
function getStore(name) {
    try {
        return unbound.flux.getStore?.(name) ?? null;
    } catch (unused) {
        return null;
    }
}
function findStore(name) {
    try {
        return unbound.metro.findStore?.(name) ?? null;
    } catch (unused) {
        return null;
    }
}
var ChannelStore = null;
var GuildStore = null;
var UserStore = null;
var SelectedChannelStore = null;
var PermissionStore = null;
var originalCan = null;
/** The unpatched PermissionStore.can, captured before patching. */ function canReal(permission, channel) {
    if (!originalCan || !channel) return false;
    try {
        return originalCan(permission, channel) === true;
    } catch (unused) {
        return false;
    }
}
function resolveChannel(input) {
    if (!input) return null;
    if (typeof input === 'string') return ChannelStore?.getChannel?.(input) ?? null;
    if (typeof input === 'object') {
        if (input.channelId != null) return ChannelStore?.getChannel?.(input.channelId) ?? null;
        return input;
    }
    return null;
}
/** Port of Vencord's isHiddenChannel. */ function isHiddenChannel(input) {
    var checkConnect = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : false;
    try {
        var channel = resolveChannel(input);
        if (!channel) return false;
        if (typeof channel.isDM === 'function' && channel.isDM()) return false;
        if (typeof channel.isGroupDM === 'function' && channel.isGroupDM()) return false;
        if (typeof channel.isMultiUserDM === 'function' && channel.isMultiUserDM()) return false;
        if (channel.type === 1 || channel.type === 3) return false; // DM / group DM
        if ([
            'browse',
            'customize',
            'guide'
        ].includes(channel.id)) return false;
        if (!channel.guild_id) return false;
        if (!canReal(VIEW_CHANNEL, channel)) return true;
        if (checkConnect && !canReal(CONNECT, channel)) return true;
        return false;
    } catch (unused) {
        return false;
    }
}
// ---------------------------------------------------------------------------
// Lock screen. Mirrors Vencord's HiddenChannelLockScreen: every field is
// shown only when the channel record actually carries it (obfuscated
// channels arrive without name/topic/permissions, so those lines vanish,
// exactly like the current desktop version).
// ---------------------------------------------------------------------------
function computeAllowedAccess(channel) {
    var raw = channel?.permissionOverwrites;
    if (!raw) return null;
    var list = Array.isArray(raw) ? raw : Object.values(raw);
    if (!list.length) return null;
    var roles = [];
    var users = [];
    for (var overwrite of list){
        var allow = bits(overwrite?.allow);
        var deny = bits(overwrite?.deny);
        if ((allow & VIEW_CHANNEL) === 0n || (deny & VIEW_CHANNEL) !== 0n) continue;
        if (overwrite.type === 0) {
            var role = GuildStore?.getRole?.(channel.guild_id, overwrite.id);
            roles.push(role?.name ? `@${role.name}` : overwrite.id);
        } else if (overwrite.type === 1) {
            var user = UserStore?.getUser?.(overwrite.id);
            users.push(user?.username ?? overwrite.id);
        }
    }
    // Administrators bypass channel overwrites entirely.
    try {
        var guildRoles = GuildStore?.getRoles?.(channel.guild_id);
        var roleValues = guildRoles ? Object.values(guildRoles) : [];
        for (var role1 of roleValues){
            if ((bits(role1?.permissions) & ADMINISTRATOR) !== 0n && role1.name) {
                var label = `@${role1.name} (Administrator)`;
                if (!roles.includes(label)) roles.push(label);
            }
        }
    } catch (unused) {
    // Role list unavailable on this build; explicit grants still show.
    }
    return {
        roles,
        users
    };
}
// One tap can reach the lock screen through two paths at once (the flux
// action interceptor and the module-level select guard), which stacked two
// identical dialogs on top of each other. Suppress repeats for the same
// channel inside a short window.
var lastLockScreen = {
    id: '',
    at: 0
};
function showLockScreen(channel) {
    var now = Date.now();
    if (channel?.id && lastLockScreen.id === channel.id && now - lastLockScreen.at < 2000) return;
    lastLockScreen = {
        id: channel?.id ?? '',
        at: now
    };
    var typeName = CHANNEL_TYPE_NAMES[channel.type] ?? 'unknown';
    var canView = canReal(VIEW_CHANNEL, channel);
    var isVoiceLike = channel.type === 2 || channel.type === 13;
    var title = `This is a ${canView ? 'locked' : 'hidden'} ${typeName} channel`;
    var lines = [];
    var name = typeof channel.name === 'string' && channel.name.length > 0 ? channel.name : undefined;
    if (name) lines.push(`#${name}`);
    if (typeof channel.topic === 'string' && channel.topic.length > 0) lines.push(channel.topic);
    if (!isVoiceLike && !name) {
        lines.push(`You can not see the name or ${channel.type === 15 ? 'posts' : 'messages'} of this channel.`);
    }
    if (!isVoiceLike && name) {
        lines.push('You can not see the messages of this channel.');
    }
    if (isVoiceLike) {
        lines.push('You can not join this channel.');
    }
    if ((channel.rateLimitPerUser ?? 0) > 0) {
        lines.push(`Slowmode: ${formatDuration(channel.rateLimitPerUser, 'seconds')}`);
    }
    if ((channel.defaultThreadRateLimitPerUser ?? 0) > 0) {
        lines.push(`Default thread slowmode: ${formatDuration(channel.defaultThreadRateLimitPerUser, 'seconds')}`);
    }
    if (isVoiceLike && channel.bitrate != null) {
        lines.push(`Bitrate: ${channel.bitrate} bits`);
    }
    if (channel.rtcRegion !== undefined) {
        lines.push(`Region: ${channel.rtcRegion ?? 'Automatic'}`);
    }
    if (isVoiceLike) {
        lines.push(`Video quality mode: ${VIDEO_QUALITY_NAMES[channel.videoQualityMode ?? 1] ?? 'Automatic'}`);
    }
    if ((channel.defaultAutoArchiveDuration ?? 0) > 0) {
        lines.push(`Default inactivity duration before archiving ${channel.type === 15 ? 'posts' : 'threads'}: ${formatDuration(channel.defaultAutoArchiveDuration, 'minutes')}`);
    }
    if (channel.defaultForumLayout != null) {
        lines.push(`Default layout: ${FORUM_LAYOUT_NAMES[channel.defaultForumLayout] ?? channel.defaultForumLayout}`);
    }
    if (channel.defaultSortOrder != null) {
        lines.push(`Default sort order: ${SORT_ORDER_NAMES[channel.defaultSortOrder] ?? channel.defaultSortOrder}`);
    }
    if ((channel.flags & REQUIRE_TAG_FLAG) !== 0) {
        lines.push('Posts on this forum require a tag to be set.');
    }
    var access = computeAllowedAccess(channel);
    if (access && (access.roles.length > 0 || access.users.length > 0)) {
        var cap = (items)=>items.length > 20 ? [
                ...items.slice(0, 20),
                `…and ${items.length - 20} more`
            ] : items;
        lines.push('');
        lines.push('Who can access this channel:');
        if (access.roles.length > 0) lines.push(`Roles: ${cap(access.roles).join(', ')}`);
        if (access.users.length > 0) lines.push(`Users: ${cap(access.users).join(', ')}`);
    }
    try {
        unbound.dialogs?.showDialog?.({
            title,
            body: lines.join('\n'),
            buttons: [
                {
                    label: 'OK'
                }
            ]
        });
    } catch (unused) {
    // No dialog host on this build; the open was still blocked.
    }
}
// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
var removeInterceptors = [];
function start() {
    ChannelStore = getStore('Channel');
    GuildStore = getStore('Guild');
    UserStore = getStore('User');
    SelectedChannelStore = getStore('SelectedChannel') ?? findStore('SelectedChannelStore') ?? (()=>{
        try {
            return unbound.metro.findByProps('getChannelId', 'getLastSelectedChannelId');
        } catch (unused) {
            return null;
        }
    })();
    PermissionStore = getStore('Permission') ?? getStore('PermissionStore') ?? findStore('PermissionStore') ?? (()=>{
        try {
            return unbound.metro.findByProps('can', 'canEveryone');
        } catch (unused) {
            return null;
        }
    })();
    if (PermissionStore && typeof PermissionStore.can === 'function') {
        originalCan = PermissionStore.can.bind(PermissionStore);
        // (1) Render hidden channels in the list, like the original's
        // RenderLevel patches: answer "yes" to the View Channel question.
        unbound.patcher.after(PermissionStore, 'can', (param)=>{
            var { args, result } = param;
            if (result) return result;
            var [permission, channel] = args ?? [];
            if (!isPermission(permission, VIEW_CHANNEL)) return result;
            if (!channel || typeof channel !== 'object' || !channel.guild_id) return result;
            return true;
        });
    }
    // (2)+(3) Intercept channel opens at the Flux layer: a hidden channel
    // never gets selected or joined; the lock screen shows instead.
    //
    // Text channels are NOT dropped outright: dropping CHANNEL_SELECT while
    // the tap also drives the navigation stack left the navigation sync
    // layer disagreeing with the selection store, which looped setState
    // until React aborted with "Maximum update depth exceeded" (seen on a
    // real device, 2026-12-02). Instead the action is rewritten into a
    // harmless re-selection of the channel that was already open, so the
    // store and the navigation stay in agreement and only the lock screen
    // appears. Voice selects do not drive that navigation, so they are
    // still dropped outright.
    var intercept = unbound.flux.interceptAction;
    if (typeof intercept === 'function') {
        var onSelect = (checkConnect)=>(action)=>{
                try {
                    var channel = ChannelStore?.getChannel?.(action?.channelId);
                    if (!channel || !isHiddenChannel(channel, checkConnect)) return undefined;
                    showLockScreen(channel);
                    if (checkConnect) return true; // Voice/stage: drop.
                    var fallback = SelectedChannelStore?.getLastSelectedChannelId?.(action?.guildId ?? channel.guild_id);
                    if (fallback && fallback !== channel.id) {
                        action.channelId = fallback;
                        return undefined; // Let the rewritten action through.
                    }
                    return true;
                } catch (unused) {
                    return true; // Never let a hidden channel open on an error.
                }
            };
        for (var [type, check] of [
            [
                'CHANNEL_SELECT',
                false
            ],
            [
                'VOICE_CHANNEL_SELECT',
                true
            ],
            [
                'SELECT_VOICE_CHANNEL',
                true
            ]
        ]){
            try {
                var remove = intercept(type, onSelect(check));
                if (typeof remove === 'function') removeInterceptors.push(remove);
            } catch (unused) {
            // Unknown action type on this build; ignore.
            }
        }
    }
    // Same guard at the action-module layer, for opens that do not dispatch
    // the actions above (mentions, deep links, search results).
    var guardModule = (props, method, checkConnect)=>{
        try {
            var mod = unbound.metro.findByProps(props);
            if (!mod || typeof mod[method] !== 'function') return;
            unbound.patcher.instead(mod, method, (ctx)=>{
                try {
                    var args = [
                        ...ctx.args ?? []
                    ];
                    var index = args.findIndex((a)=>typeof a === 'string' && ChannelStore?.getChannel?.(a));
                    var channel = index >= 0 ? ChannelStore.getChannel(args[index]) : null;
                    if (channel && isHiddenChannel(channel, checkConnect)) {
                        showLockScreen(channel);
                        if (checkConnect) return undefined; // Voice/stage: block.
                        // Text: re-target the open at the channel already
                        // selected in this guild (same no-op trick as the
                        // flux interceptor) instead of blocking outright.
                        var fallback = SelectedChannelStore?.getLastSelectedChannelId?.(channel.guild_id);
                        if (fallback && fallback !== channel.id) {
                            args[index] = fallback;
                            return ctx.original(...args);
                        }
                        return undefined;
                    }
                } catch (unused) {
                // Fall through to the original call.
                }
                return ctx.original(...ctx.args);
            });
        } catch (unused) {
        // Module not found under that name on this build.
        }
    };
    guardModule('selectChannel', 'selectChannel', false);
    guardModule('selectVoiceChannel', 'selectVoiceChannel', true);
    // (4) Hidden channels never show as unread.
    if (settings.hideUnreads) {
        try {
            var ReadStateStore = findStore('ReadStateStore') ?? unbound.metro.findByProps('hasUnread', 'getUnreadCount');
            if (ReadStateStore && typeof ReadStateStore.hasUnread === 'function') {
                unbound.patcher.after(ReadStateStore, 'hasUnread', (param)=>{
                    var { args, result } = param;
                    if (!result) return result;
                    var channel = ChannelStore?.getChannel?.(args?.[0]);
                    if (channel && isHiddenChannel(channel)) return false;
                    return result;
                });
            }
        } catch (unused) {
        // Read state store not found; unreads stay as they are.
        }
    }
    // (5) Some builds filter hidden channels out of the guild channel
    // store's own list computation, before PermissionStore.can is ever
    // asked — those channels then never reach the list at all (the desktop
    // original patches the same layer). Where the store's accessor accepts
    // an include-hidden flag (desktop-style signature), re-run it with the
    // flag and keep the flagged result only when it demonstrably contains
    // more channels; otherwise the original result stands untouched.
    try {
        var GuildChannelStore = getStore('GuildChannel') ?? findStore('GuildChannelStore') ?? (()=>{
            try {
                return unbound.metro.findByProps('getChannels');
            } catch (unused) {
                return null;
            }
        })();
        var channelCount = (value)=>{
            if (!value) return null;
            if (typeof value.count === 'number') return value.count;
            if (Array.isArray(value.records)) return value.records.length;
            if (Array.isArray(value)) return value.length;
            if (typeof value === 'object') return Object.keys(value).length;
            return null;
        };
        for (var method of [
            'getChannels',
            'getMutableGuildChannels'
        ]){
            if (!GuildChannelStore || typeof GuildChannelStore[method] !== 'function') continue;
            unbound.patcher.after(GuildChannelStore, method, (ctx)=>{
                try {
                    if (ctx.args?.[1] === true) return ctx.result;
                    var flagged = ctx.original(ctx.args?.[0], true);
                    var flaggedCount = channelCount(flagged);
                    var normalCount = channelCount(ctx.result);
                    if (flaggedCount != null && normalCount != null && flaggedCount > normalCount) {
                        return flagged;
                    }
                } catch (unused) {
                // The flagged call is not supported here; keep the original.
                }
                return ctx.result;
            });
        }
    } catch (unused) {
    // Guild channel store not found; the can() patch alone still applies.
    }
    // Nudge stores so the channel list recomputes with the patches applied.
    try {
        PermissionStore?.emitChange?.();
    } catch (unused) {
    // The list refreshes on next navigation instead.
    }
}
function stop() {
    for (var remove of removeInterceptors){
        try {
            remove();
        } catch (unused) {
        // Already removed.
        }
    }
    removeInterceptors = [];
    unbound.patcher.unpatchAll();
}
return {
  SettingsPanel: SettingsPanel,
  start: start,
  stop: stop
};
})();return this.__plugin;}})