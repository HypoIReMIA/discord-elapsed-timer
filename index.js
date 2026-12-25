
({
    onLoad() {
        const { metro, patcher, logger } = vendetta;
        const RowManager = metro.findByName("RowManager");
        const SelectedChannelStore = metro.findByStoreName("SelectedChannelStore");
        const MessageStore = metro.findByStoreName("MessageStore");
        const UserStore = metro.findByStoreName("UserStore");
        const dispatcher = metro.common?.FluxDispatcher;

        if (typeof RowManager?.prototype?.generate !== "function") {
            throw new Error("Discord's message row generator wasn't found");
        }
        if (typeof SelectedChannelStore?.getChannelId !== "function" ||
            typeof MessageStore?.getMessages !== "function" ||
            typeof UserStore?.getCurrentUser !== "function" ||
            typeof dispatcher?.dispatch !== "function") {
            throw new Error("Discord's message stores or dispatcher weren't found");
        }

        const pendingRedraw = new Set();
        let activeTarget = null;
        let activeMessageId = null;
        let lastChannelId = null;
        let unpatch = null;
        let interval = null;

        function messageTime(message) {
            const raw = message?.timestamp;
            let value;

            if (raw != null && typeof raw.valueOf === "function") {
                const numeric = Number(raw.valueOf());
                if (Number.isFinite(numeric) && numeric > 0) value = numeric;
            }

            if (value == null && raw != null) {
                const parsed = Date.parse(String(raw));
                if (Number.isFinite(parsed)) value = parsed;
            }

            if (value == null && message?.id) {
                try {
                    value = Number((BigInt(message.id) >> 22n) + 1420070400000n);
                } catch (_) {}
            }

            return value;
        }

        function formatElapsed(timestamp) {
            const total = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
            const hours = Math.floor(total / 3600);
            const minutes = Math.floor((total % 3600) / 60);
            const seconds = total % 60;

            return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
        }
                unpatch = patcher.after("generate", RowManager.prototype, ([args], row) => {
            try {
                const rowMessage = row?.type === 1 ? row.message : undefined;
                const sourceMessage = args?.message;

                if (!rowMessage || !sourceMessage) return;

                if (pendingRedraw.delete(rowMessage.id)) {
                    row.changeType = 2;
                }

                if (typeof rowMessage.timestamp !== "string") return;

                const baseTimestamp = rowMessage.timestamp.replace(
                    / · \d{2,}:\d{2}:\d{2}$/,
                    ""
                );

                rowMessage.timestamp = baseTimestamp;

                if (rowMessage.id !== activeMessageId) return;
                if (sourceMessage.author?.id !== UserStore.getCurrentUser()?.id) return;

                const timestamp = messageTime(sourceMessage);
                if (!Number.isFinite(timestamp)) return;

                rowMessage.timestamp = `${baseTimestamp} · ${formatElapsed(timestamp)}`;
            } catch (error) {
                logger.error("Elapsed Timer couldn't update the latest sent message", error);
            }
        });

        function redrawMessage(channelId, messageId) {
            if (!channelId || !messageId) return;

            pendingRedraw.add(messageId);

            setTimeout(() => {
                try {
                    dispatcher.dispatch({
                        type: "MESSAGE_UPDATE",
                        message: {
                            id: messageId,
                            channel_id: channelId
                        }
                    });
                } catch (error) {
                    logger.error("Elapsed Timer couldn't refresh a message", error);
                }
            }, 0);
        }
                function refreshLatestSentMessage() {
            try {
                const channelId = SelectedChannelStore.getChannelId();
                const userId = UserStore.getCurrentUser()?.id;

                if (!channelId || !userId) {
                    if (activeTarget) {
                        redrawMessage(activeTarget.channelId, activeTarget.id);
                    }

                    activeTarget = null;
                    activeMessageId = null;
                    lastChannelId = null;
                    return;
                }

                const collection = MessageStore.getMessages(channelId);
                const messages = collection?.toArray?.() ?? collection?._array ?? [];

                if (lastChannelId !== channelId) {
                    if (activeTarget) {
                        redrawMessage(activeTarget.channelId, activeTarget.id);
                    }

                    activeTarget = null;
                    activeMessageId = null;
                    lastChannelId = channelId;

                    for (const message of messages.slice(-60)) {
                        if (message?.id) {
                            redrawMessage(channelId, message.id);
                        }
                    }
                }

                let latest = null;

                for (let i = messages.length - 1; i >= 0; i--) {
                    const message = messages[i];

                    if (message?.author?.id === userId) {
                        latest = message;
                        break;
                    }
                }

                const nextTarget = latest?.id
                    ? {
                        channelId: latest.channel_id ?? channelId,
                        id: latest.id
                    }
                    : null;

                const changed =
                    activeTarget?.id !== nextTarget?.id ||
                    activeTarget?.channelId !== nextTarget?.channelId;

                if (changed && activeTarget) {
                    redrawMessage(activeTarget.channelId, activeTarget.id);
                }

                activeTarget = nextTarget;
                activeMessageId = nextTarget?.id ?? null;

                if (activeTarget) {
                    redrawMessage(activeTarget.channelId, activeTarget.id);
                }
            } catch (error) {
                logger.error("Elapsed Timer couldn't find the latest sent message", error);
            }
        }

        interval = setInterval(refreshLatestSentMessage, 1000);
        refreshLatestSentMessage();

        this._elapsedTimerCleanup = () => {
            if (interval !== null) clearInterval(interval);

            if (activeTarget) {
                redrawMessage(activeTarget.channelId, activeTarget.id);
            }

            if (unpatch) unpatch();

            pendingRedraw.clear();
            activeTarget = null;
            activeMessageId = null;
            lastChannelId = null;

            delete this._elapsedTimerCleanup;
        };
    },

    onUnload() {
        this._elapsedTimerCleanup?.();
    }
})
