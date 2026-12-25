({
    onLoad() {
        const { metro, patcher, logger } = vendetta;
        const RowManager = metro.findByName("RowManager");
        const SelectedChannelStore = metro.findByStoreName("SelectedChannelStore");
        const MessageStore = metro.findByStoreName("MessageStore");
        const dispatcher = metro.common?.FluxDispatcher;

        if (typeof RowManager?.prototype?.generate !== "function") {
            throw new Error("Discord's message row generator wasn't found");
        }
        if (typeof SelectedChannelStore?.getChannelId !== "function" ||
            typeof MessageStore?.getMessages !== "function" ||
            typeof dispatcher?.dispatch !== "function") {
            throw new Error("Discord's message stores or dispatcher weren't found");
        }

        const pendingRedraw = new Set();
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

        unpatch = patcher.after("generate", RowManager.prototype, ([options], row) => {
            try {
                const renderedMessage = row?.type === 1 ? row.message : undefined;
                const sourceMessage = options?.message;

                if (!renderedMessage || !sourceMessage ||
                    typeof renderedMessage.timestamp !== "string") return;

                const timestamp = messageTime(sourceMessage);
                if (!Number.isFinite(timestamp)) return;

                if (pendingRedraw.delete(sourceMessage.id)) {
                    row.changeType = 2;
                }

                renderedMessage.timestamp =
                    `${renderedMessage.timestamp} · ${formatElapsed(timestamp)}`;
            } catch (error) {
                logger.error("Elapsed Timer couldn't update a message timestamp", error);
            }
        });

        function redrawMessage(channelId, messageId) {
            pendingRedraw.add(messageId);

            setTimeout(() => {
                try {
                    dispatcher.dispatch({
                        type: "MESSAGE_UPDATE",
                        message: { id: messageId, channel_id: channelId }
                    });
                } catch (error) {
                    logger.error("Elapsed Timer couldn't refresh a message", error);
                }
            }, 0);

            setTimeout(() => pendingRedraw.delete(messageId), 3000);
        }

        function refreshVisibleMessages() {
            try {
                const channelId = SelectedChannelStore.getChannelId();
                if (!channelId) return;

                const collection = MessageStore.getMessages(channelId);
                const messages = collection?.toArray?.() ?? collection?._array ?? [];

                for (const message of messages.slice(-60)) {
                    if (message?.id && message?.channel_id) {
                        redrawMessage(message.channel_id, message.id);
                    }
                }
            } catch (error) {
                logger.error("Elapsed Timer couldn't refresh the chat", error);
            }
        }

        interval = setInterval(refreshVisibleMessages, 1000);
        refreshVisibleMessages();

        this._elapsedTimerCleanup = () => {
            if (interval !== null) clearInterval(interval);
            if (unpatch) unpatch();
            pendingRedraw.clear();
            delete this._elapsedTimerCleanup;
        };
    },

    onUnload() {
        this._elapsedTimerCleanup?.();
    }
})
