({
    onLoad() {
        const RowManager = vendetta.metro.findByName("RowManager");

        if (typeof RowManager?.prototype?.generate !== "function") {
            vendetta.ui.toasts.showToast("RowManager: NOT FOUND");
            return;
        }

        vendetta.patcher.after(
            "generate",
            RowManager.prototype,
            ([args], row) => {
                const messageRow = row?.type === 1 ? row.message : null;
                if (!messageRow || !args?.message) return;

                const original = messageRow.timestamp || "";
                if (!original.includes(" · TEST")) {
                    messageRow.timestamp = original + " · TEST";
                }
            }
        );

        vendetta.ui.toasts.showToast("RowManager patch registered");
    }
})
