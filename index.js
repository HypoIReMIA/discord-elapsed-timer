
({
    onLoad() {
        const { metro, patcher, logger } = vendetta;
        const RowManager = metro.findByName("RowManager");
        const SelectedChannelStore = metro.findByStoreName("SelectedChannelStore");
        const MessageStore = metro.findByStoreName("MessageStore");
        const UserStore = metro.findByStoreName("UserStore");
        const dispatcher = metro.common?.FluxDispatcher;

        if (typeof RowManager?.prototype?.generate !== "function") throw new Error("Discord's message row generator wasn't found");
        if (typeof SelectedChannelStore?.getChannelId !== "function" ||
            typeof MessageStore?.getMessages !== "function" ||
            typeof MessageStore?.getMessage !== "function" ||
            typeof UserStore?.getCurrentUser !== "function" ||
            typeof dispatcher?.subscribe !== "function" ||
            typeof dispatcher?.unsubscribe !== "function" ||
            typeof dispatcher?.dispatch !== "function") {
            throw new Error("Discord's message stores or event dispatcher weren't found");
        }

        const REDRAW_FLAG = 0x10000000;
        const pendingRedraw = new Set();
        const baseTimestamps = new Map();
        let activeTarget = null;
        let activeChannelId = null;
        let interval = null;
        let unpatch = null;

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
            const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
            const hours = Math.floor(elapsed / 3600);
            const minutes = Math.floor((elapsed % 3600) / 60);
            const seconds = elapsed % 60;
            return [hours, minutes, seconds].map(v => String(v).padStart(2, "0")).join(":");
        }

        function redrawMessage(channelId, messageId) {
            if (!channelId || !messageId) return;
            const record = MessageStore.getMessage(channelId, messageId);
            if (!record) return;

            pendingRedraw.add(messageId);
            if (pendingRedraw.size > 500) pendingRedraw.delete(pendingRedraw.values().next().value);

            try {
                dispatcher.dispatch({
                    type: "MESSAGE_UPDATE",
                    message: {
                        id: messageId,
                        channel_id: channelId,
                        flags: (record.flags | 0) ^ REDRAW_FLAG
                    }
                });
            } catch (error) {
                pendingRedraw.delete(messageId);
                logger.error("Elapsed Timer couldn't redraw a message", error);
            }
        }

        function setActiveTarget(message, channelId) {
            const next = message?.id ? {
                id: message.id,
                channelId: message.channel_id ?? channelId,
                nonce: message.nonce ?? null,
                startedAt: messageTime(message)
            } : null;

            if (activeTarget?.id === next?.id && activeTarget?.channelId === next?.channelId) {
                if (next?.nonce) activeTarget.nonce = next.nonce;
                if (next?.startedAt) activeTarget.startedAt = next.startedAt;
                return;
            }

            const previous = activeTarget;
            activeTarget = next;
            if (previous) redrawMessage(previous.channelId, previous.id);
            if (activeTarget) redrawMessage(activeTarget.channelId, activeTarget.id);
        }
                function findLatestOwnMessage(channelId) {
            const userId = currentUserId();
            if (!channelId || !userId) return null;
            const messages = loadedMessages(channelId);
            for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i]?.author?.id === userId) return messages[i];
            }
            return null;
        }

        function selectChannel(channelId) {
            if (!channelId) {
                activeChannelId = null;
                setActiveTarget(null);
                return;
            }
            if (activeChannelId === channelId) return;
            activeChannelId = channelId;
            setActiveTarget(findLatestOwnMessage(channelId), channelId);
        }

        function onMessageCreate(payload) {
            const message = payload?.message;
            const channelId = message?.channel_id ?? payload?.channelId;
            if (!message?.id || !channelId || channelId !== SelectedChannelStore.getChannelId()) return;
            if (message.author?.id !== currentUserId()) return;
            setActiveTarget(message, channelId);
        }

        function onChannelSelect(payload) {
            const requested = payload?.channelId ?? payload?.channel_id ?? null;
            setTimeout(() => {
                const selected = SelectedChannelStore.getChannelId() ?? requested;
                if (selected !== activeChannelId) selectChannel(selected);
            }, 0);
        }

        function decorateRow([input], row) {
            try {
                const message = row?.type === 1 ? row.message : null;
                if (!message?.id) return;

                if (pendingRedraw.delete(message.id)) row.changeType = 2;

                const existing = typeof message.timestamp === "string" ? message.timestamp : "";
                if (!baseTimestamps.has(message.id)) {
                    baseTimestamps.set(message.id, existing.replace(/ · \d{2,}:\d{2}:\d{2}$/, ""));
                    if (baseTimestamps.size > 2000) baseTimestamps.delete(baseTimestamps.keys().next().value);
                }

                const base = baseTimestamps.get(message.id);
                if (typeof base !== "string") return;
                message.timestamp = base;

                if (!activeTarget || message.id !== activeTarget.id) return;
                if (activeTarget.channelId !== (message.channel_id ?? input?.channelId ?? input?.message?.channel_id)) return;

                const source = input?.message;
                const stored = MessageStore.getMessage(activeTarget.channelId, activeTarget.id);
                const authorId = source?.author?.id ?? stored?.author?.id;
                if (authorId !== currentUserId()) return;

                const startedAt = activeTarget.startedAt ?? messageTime(source) ?? messageTime(stored);
                if (!Number.isFinite(startedAt)) return;

                message.timestamp = base ? base + " · " + formatElapsed(startedAt) : formatElapsed(startedAt);
            } catch (error) {
                logger.error("Elapsed Timer couldn't decorate a message row", error);
            }
        }
                unpatch = patcher.after("generate", RowManager.prototype, decorateRow);
        dispatcher.subscribe("MESSAGE_CREATE", onMessageCreate);
        dispatcher.subscribe("CHANNEL_SELECT", onChannelSelect);

        selectChannel(SelectedChannelStore.getChannelId());

        interval = setInterval(() => {
            if (activeTarget) redrawMessage(activeTarget.channelId, activeTarget.id);
        }, 1000);

        this._elapsedTimerCleanup = () => {
            if (interval !== null) clearInterval(interval);
            interval = null;
            dispatcher.unsubscribe("MESSAGE_CREATE", onMessageCreate);
            dispatcher.unsubscribe("CHANNEL_SELECT", onChannelSelect);

            const previous = activeTarget;
            activeTarget = null;
            if (previous) redrawMessage(previous.channelId, previous.id);

            if (unpatch) unpatch();
            unpatch = null;
            pendingRedraw.clear();
            baseTimestamps.clear();
            activeChannelId = null;
            delete this._elapsedTimerCleanup;
        };
    },

    onUnload() {
        this._elapsedTimerCleanup?.();
    }
})
