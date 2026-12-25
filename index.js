({
    onLoad() {
        const hooks = vendetta.metro.findByProps(
            "onMessageRow",
            "redrawMessage"
        );

        if (!hooks) {
            vendetta.ui.toasts.showToast("Message-row hooks: NOT FOUND");
            return;
        }

        if (typeof hooks.onMessageRow !== "function") {
            vendetta.ui.toasts.showToast("onMessageRow: NOT A FUNCTION");
            return;
        }

        hooks.onMessageRow("elapsed-timer-test", (row, message) => {
            if (!row || !message?.id) return;
            row.timestamp = (row.timestamp || "") + " · TEST";
        });

        vendetta.ui.toasts.showToast("Message-row hook registered");
    }
})
