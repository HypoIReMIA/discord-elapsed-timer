({
    onLoad() {
        const hooks = vendetta.metro.findByProps(
            "onMessageRow",
            "redrawMessage"
        );

        if (!hooks || typeof hooks.onMessageRow !== "function") {
            throw new Error("Message-row hook not found");
        }

        this.unpatch = hooks.onMessageRow(
            "elapsed-timer-test",
            (row, message) => {
                if (!row || !message?.id) return;
                row.timestamp = (row.timestamp || "") + " · TEST";
            }
        );
    },

    onUnload() {
        this.unpatch?.();
    }
})
