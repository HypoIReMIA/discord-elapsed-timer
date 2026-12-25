(() => {
    let cleanup = null;

    return {
        onLoad() {
            cleanup?.();
            cleanup = null;

            const metro = vendetta.metro;
            const RowManager = metro.findByName("RowManager");
            const dispatcher = metro.common?.FluxDispatcher;
            const messageStore = metro.findByStoreName("MessageStore");
            const userStore = metro.findByStoreName("UserStore");
            const channelStore = metro.findByStoreName("SelectedChannelStore");

            if (typeof RowManager?.prototype?.generate !== "function") {
                vendetta.ui.toasts.showToast("Elapsed Timer: RowManager not found");
                return;
            }

            if (!dispatcher || !messageStore || !userStore || !channelStore) {
                vendetta.ui.toasts.showToast("Elapsed Timer: required Discord stores unavailable");
                return;
            }

            let unpatch = null;
            const subscriptions = [];
            let refreshTimer = null;
            let tickTimer = null;
            let activeTarget = null;

            const needsRedraw = new Set();
            const originalTimestamps = new WeakMap();

            const currentChannelId = () => channelStore.getChannelId?.();
            const currentUserId = () => userStore.getCurrentUser?.()?.id;

            function getLoadedMessages(channelId) {
                const collection = messageStore.getMessages?.(channelId);

                if (Array.isArray(collection)) return collection;

                return collection?.toArray?.() ?? collection?._array ?? [];
            }

            function getLatestOwnMessage(channelId) {
                const userId = currentUserId();

                if (!channelId || !userId) return null;

                let latest = null;

                for (const message of getLoadedMessages(channelId)) {
                    const authorId = message?.author?.id ?? message?.author_id;

                    if (authorId !== userId || !message?.id) continue;

                    if (!latest || String(message.id) > String(latest.id)) {
                        latest = message;
                    }
                }

                if (!latest) return null;

                const snowflakeTime =
                    Math.floor(Number(latest.id) / 4194304) + 1420070400000;

                const parsedTimestamp = Date.parse(latest.timestamp ?? "");

                return {
                    id: String(latest.id),
                    channelId: String(channelId),
                    startedAt: Number.isFinite(snowflakeTime)
                        ? snowflakeTime
                        : (Number.isFinite(parsedTimestamp)
                            ? parsedTimestamp
                            : Date.now())
                };
            }

            function formatElapsed(startedAt) {
                const elapsed = Math.max(0, Date.now() - startedAt);

                if (elapsed < 60000) {
                    const seconds = Math.floor(elapsed / 1000);

                    return `00:${String(seconds).padStart(2, "0")}`;
                }

                const units = [
                    [31536000000, "year"],
                    [2592000000, "month"],
                    [604800000, "week"],
                    [86400000, "day"],
                    [3600000, "hour"],
                    [60000, "minute"]
                ];

                for (const [size, name] of units) {
                    if (elapsed >= size) {
                        const count = Math.floor(elapsed / size);

                        return `${count} ${name}${count === 1 ? "" : "s"} ago`;
                    }
                }

                return "1 minute ago";
            }
                        function redrawMessage(channelId, messageId) {
                if (!channelId || !messageId) return;

                needsRedraw.add(String(messageId));

                setTimeout(() => {
                    try {
                        dispatcher.dispatch({
                            type: "MESSAGE_UPDATE",
                            message: {
                                id: String(messageId),
                                channel_id: String(channelId)
                            }
                        });
                    } catch (error) {
                        console.error("[Elapsed Timer] Redraw failed", error);
                    }
                }, 0);
            }

            function updateTarget() {
                const channelId = currentChannelId();
                const next = getLatestOwnMessage(channelId);

                if (
                    activeTarget?.id === next?.id &&
                    activeTarget?.channelId === next?.channelId
                ) {
                    return;
                }

                const previous = activeTarget;
                activeTarget = next;

                if (previous) {
                    redrawMessage(previous.channelId, previous.id);
                }

                if (next) {
                    redrawMessage(next.channelId, next.id);
                }
            }

            function scheduleNextTick() {
                clearTimeout(tickTimer);

                if (!activeTarget) return;

                const elapsed = Math.max(
                    0,
                    Date.now() - activeTarget.startedAt
                );

                let delay;

                if (elapsed < 60000) {
                    delay = 1000 - (elapsed % 1000);
                } else {
                    const units = [
                        31536000000,
                        2592000000,
                        604800000,
                        86400000,
                        3600000,
                        60000
                    ];

                    const unit =
                        units.find(size => elapsed >= size) || 60000;

                    delay = unit - (elapsed % unit);
                }

                tickTimer = setTimeout(() => {
                    if (activeTarget) {
                        redrawMessage(
                            activeTarget.channelId,
                            activeTarget.id
                        );

                        scheduleNextTick();
                    }
                }, Math.max(250, delay + 50));
            }

            function refreshTarget() {
                updateTarget();
                scheduleNextTick();
            }

            unpatch = vendetta.patcher.after(
                "generate",
                RowManager.prototype,
                ([args], row) => {
                    const messageRow =
                        row?.type === 1 ? row.message : null;

                    const message = args?.message;

                    if (!messageRow || !message?.id) return;

                    const id = String(message.id);
                    const currentTimestamp =
                        String(messageRow.timestamp ?? "");

                    if (needsRedraw.delete(id)) {
                        row.changeType = 2;
                    }

                    let original = originalTimestamps.get(messageRow);

                    // Only save a real timestamp. Never cache an empty value.
                    if (!original) {
                        if (
                            !currentTimestamp ||
                            currentTimestamp.includes(" · ")
                        ) {
                            return;
                        }

                        original = currentTimestamp;
                        originalTimestamps.set(messageRow, original);
                    }

                    const isTarget =
                        activeTarget &&
                        id === activeTarget.id &&
                        String(message.channel_id) === activeTarget.channelId &&
                        activeTarget.channelId ===
                            String(currentChannelId());

                    if (isTarget) {
                        messageRow.timestamp =
                            `${original} · ${formatElapsed(activeTarget.startedAt)}`;
                    } else if (
                        currentTimestamp.startsWith(`${original} · `)
                    ) {
                        messageRow.timestamp = original;
                    }
                }
            );

            const subscribe = (event, callback) => {
                dispatcher.subscribe(event, callback);

                subscriptions.push(() => {
                    dispatcher.unsubscribe(event, callback);
                });
            };

            const delayedRefresh = () => {
                clearTimeout(refreshTimer);
                refreshTimer = setTimeout(refreshTarget, 150);
            };

            subscribe("MESSAGE_CREATE", payload => {
                const message = payload?.message;

                if (
                    message?.author?.id === currentUserId() &&
                    String(message.channel_id) ===
                        String(currentChannelId())
                ) {
                    delayedRefresh();
                }
            });

            subscribe("CHANNEL_SELECT", delayedRefresh);

            refreshTarget();

            vendetta.ui.toasts.showToast("Elapsed Timer: running");

            cleanup = () => {
                clearTimeout(refreshTimer);
                clearTimeout(tickTimer);

                for (const unsubscribe of subscriptions) {
                    unsubscribe();
                }

                unpatch?.();
                unpatch = null;
                activeTarget = null;
            };
        },

        onUnload() {
            cleanup?.();
            cleanup = null;
        }
    };
})()
