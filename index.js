
({
    onLoad() {
        const { metro, logger } = vendetta;
        const SelectedChannelStore = metro.findByStoreName("SelectedChannelStore");
        const MessageStore = metro.findByStoreName("MessageStore");
        const UserStore = metro.findByStoreName("UserStore");
        const dispatcher = metro.common?.FluxDispatcher;
        const rowHooks = metro.findByProps("onMessageRow", "redrawMessage");

        if (typeof SelectedChannelStore?.getChannelId !== "function" ||
            typeof MessageStore?.getMessages !== "function" ||
            typeof MessageStore?.getMessage !== "function" ||
            typeof UserStore?.getCurrentUser !== "function" ||
            typeof dispatcher?.subscribe !== "function" ||
            typeof dispatcher?.unsubscribe !== "function") {
            throw new Error("Discord's message stores or event dispatcher weren't found");
        }

        if (typeof rowHooks?.onMessageRow !== "function" ||
            typeof rowHooks?.redrawMessage !== "function") {
            throw new Error("Endcord's native message-row hooks weren't found");
        }

        const baseTimestamps = new Map();
        let activeTarget = null;
        let activeChannelId = null;
        let refreshTimeout = null;
        let unpatchRows = null;
        let stopped = false;

        function currentUserId() {
            return UserStore.getCurrentUser()?.id;
        }

        function loadedMessages(channelId) {
            const collection = MessageStore.getMessages(channelId);
            return collection?.toArray?.() ?? collection?._array ?? [];
        }

        function messageTime(message) {
            if (message?.id) {
                try {
                    const value = Number((BigInt(message.id) >> 22n) + 1420070400000n);
                    if (Number.isFinite(value) && value > 0) return value;
                } catch (_) {}
            }

            const raw = message?.timestamp;
            if (raw != null) {
                const numeric = Number(raw.valueOf?.());
                if (Number.isFinite(numeric) && numeric > 0) return numeric;
                const parsed = Date.parse(String(raw));
                if (Number.isFinite(parsed)) return parsed;
            }
            return null;
        }

        function formatElapsed(startedAt) {
            const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));

            if (seconds < 60) {
                return "00:" + String(seconds).padStart(2, "0");
            }

            const minutes = Math.floor(seconds / 60);
            if (minutes < 60) {
                return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
            }

            const hours = Math.floor(minutes / 60);
            if (hours < 24) {
                return hours + (hours === 1 ? " hour ago" : " hours ago");
            }

            const days = Math.floor(hours / 24);
            if (days < 7) {
                return days + (days === 1 ? " day ago" : " days ago");
            }

            const weeks = Math.floor(days / 7);
            if (days < 30) {
                return weeks + (weeks === 1 ? " week ago" : " weeks ago");
            }

            const months = Math.floor(days / 30);
            if (days < 365) {
                return months + (months === 1 ? " month ago" : " months ago");
            }

            const years = Math.floor(days / 365);
            return years + (years === 1 ? " year ago" : " years ago");
        }

        function nextRefreshDelay(startedAt) {
            const elapsed = Math.max(0, Date.now() - startedAt);
            let unit;

            if (elapsed < 60000) unit = 1000;
            else if (elapsed < 3600000) unit = 60000;
            else if (elapsed < 86400000) unit = 3600000;
            else if (elapsed < 604800000) unit = 86400000;
            else if (elapsed < 2592000000) unit = 604800000;
            else if (elapsed < 31536000000) unit = 2592000000;
            else unit = 31536000000;

            let nextBoundary = (Math.floor(elapsed / unit) + 1) * unit;
            const formatBoundaries = [60000, 3600000, 86400000, 604800000, 2592000000, 31536000000];
            for (const boundary of formatBoundaries) {
                if (boundary > elapsed && boundary < nextBoundary) nextBoundary = boundary;
            }
            return Math.max(250, nextBoundary - elapsed);
        }

        function redrawMessage(channelId, messageId) {
            if (!channelId || !messageId) return;
            try {
                rowHooks.redrawMessage(channelId, messageId);
            } catch (error) {
                logger.error("Elapsed Timer couldn't redraw a message", error);
            }
        }
                function scheduleRefresh() {
            if (refreshTimeout !== null) clearTimeout(refreshTimeout);
            refreshTimeout = null;

            if (stopped || !activeTarget || !Number.isFinite(activeTarget.startedAt)) return;

            const targetId = activeTarget.id;
            const targetChannelId = activeTarget.channelId;
            refreshTimeout = setTimeout(() => {
                refreshTimeout = null;
                if (stopped || !activeTarget ||
                    activeTarget.id !== targetId ||
                    activeTarget.channelId !== targetChannelId) return;

                redrawMessage(targetChannelId, targetId);
                scheduleRefresh();
            }, nextRefreshDelay(activeTarget.startedAt));
        }

        function setActiveTarget(message, channelId) {
            const next = message?.id ? {
                id: String(message.id),
                channelId: String(message.channel_id ?? channelId),
                startedAt: messageTime(message)
            } : null;

            if (activeTarget?.id === next?.id &&
                activeTarget?.channelId === next?.channelId) {
                if (next?.startedAt && next.startedAt !== activeTarget.startedAt) {
                    activeTarget.startedAt = next.startedAt;
                    redrawMessage(activeTarget.channelId, activeTarget.id);
                    scheduleRefresh();
                }
                return;
            }

            const previous = activeTarget;
            activeTarget = next;

            if (previous) redrawMessage(previous.channelId, previous.id);
            if (activeTarget) redrawMessage(activeTarget.channelId, activeTarget.id);

            scheduleRefresh();
        }

        function findLatestOwnMessage(channelId) {
            const userId = currentUserId();
            if (!channelId || !userId) return null;

            let latest = null;
            let latestTime = -1;

            for (const message of loadedMessages(channelId)) {
                if (message?.author?.id !== userId) continue;

                const time = messageTime(message);
                if (time !== null && time >= latestTime) {
                    latest = message;
                    latestTime = time;
                }
            }

            return latest;
        }

        function selectChannel(channelId) {
            activeChannelId = channelId ? String(channelId) : null;
            if (!activeChannelId) {
                setActiveTarget(null);
                return;
            }
            setActiveTarget(findLatestOwnMessage(activeChannelId), activeChannelId);
        }

        function onMessageCreate(payload) {
            const message = payload?.message;
            const channelId = message?.channel_id ?? payload?.channelId;
            if (!message?.id || !channelId) return;
            if (message.author?.id !== currentUserId()) return;
            if (String(channelId) !== String(SelectedChannelStore.getChannelId())) return;

            // MESSAGE_CREATE can arrive before the new message is fully present in MessageStore.
            setTimeout(() => {
                if (stopped || String(SelectedChannelStore.getChannelId()) !== String(channelId)) return;
                const latest = findLatestOwnMessage(channelId);
                setActiveTarget(latest ?? message, channelId);
            }, 100);
        }

        function onChannelSelect(payload) {
            const requested = payload?.channelId ?? payload?.channel_id ?? null;
            setTimeout(() => {
                if (stopped) return;
                const selected = requested ?? SelectedChannelStore.getChannelId();
                if (selected !== activeChannelId) selectChannel(selected);
                else if (selected) setActiveTarget(findLatestOwnMessage(selected), selected);
            }, 100);
        }
                function decorateRow(row, message) {
            try {
                if (!row || !message?.id) return;

                const messageId = String(message.id);
                const channelId = String(message.channel_id ?? message.channelId ?? "");
                const originalTimestamp = typeof row.timestamp === "string" ? row.timestamp : "";

                if (!baseTimestamps.has(messageId)) {
                    baseTimestamps.set(messageId, originalTimestamp);
                    if (baseTimestamps.size > 2000) {
                        baseTimestamps.delete(baseTimestamps.keys().next().value);
                    }
                }

                const base = baseTimestamps.get(messageId) ?? originalTimestamp;
                const stored = MessageStore.getMessage(channelId, messageId);
                const authorId = message.author?.id ?? stored?.author?.id;
                const isTarget = !!activeTarget &&
                    messageId === activeTarget.id &&
                    channelId === activeTarget.channelId &&
                    authorId === currentUserId();

                // Restore every non-target row to its original timestamp.
                if (!isTarget) {
                    if (row.timestamp !== base) row.timestamp = base;
                    return;
                }

                const startedAt = activeTarget.startedAt ?? messageTime(message) ?? messageTime(stored);
                if (!Number.isFinite(startedAt)) {
                    if (row.timestamp !== base) row.timestamp = base;
                    return;
                }

                const elapsed = formatElapsed(startedAt);
                row.timestamp = base ? base + " · " + elapsed : elapsed;
            } catch (error) {
                logger.error("Elapsed Timer couldn't decorate a message row", error);
            }
        }

        unpatchRows = rowHooks.onMessageRow("discord-elapsed-timer", decorateRow);

        dispatcher.subscribe("MESSAGE_CREATE", onMessageCreate);
        dispatcher.subscribe("CHANNEL_SELECT", onChannelSelect);

        selectChannel(SelectedChannelStore.getChannelId());

        this._elapsedTimerCleanup = () => {
            stopped = true;
            if (refreshTimeout !== null) clearTimeout(refreshTimeout);
            refreshTimeout = null;

            dispatcher.unsubscribe("MESSAGE_CREATE", onMessageCreate);
            dispatcher.unsubscribe("CHANNEL_SELECT", onChannelSelect);

            const previous = activeTarget;
            activeTarget = null;
            if (previous) redrawMessage(previous.channelId, previous.id);

            if (typeof unpatchRows === "function") unpatchRows();
            unpatchRows = null;
            baseTimestamps.clear();
            activeChannelId = null;
            delete this._elapsedTimerCleanup;
        };
    },

    onUnload() {
        this._elapsedTimerCleanup?.();
    }
})
