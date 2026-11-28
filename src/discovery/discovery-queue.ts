export default class DiscoveryQueue<Item> {
    private readonly items: Item[] = [];
    private running = false;
    private stopped = false;
    private stoppedResolver: (() => void) | undefined;
    private stoppedPromise = new Promise<void>((resolve) => {
        this.stoppedResolver = resolve;
    });
    private delayTimer: NodeJS.Timeout | undefined;
    private delayResolve: (() => void) | undefined;

    constructor(
        private readonly processItem: (item: Item) => Promise<void>,
        private readonly onFailure?: (item: Item, err: unknown) => Promise<void>,
        private readonly emptyDelayMs: number = 1000,
        private readonly retryDelayMs: number = 60000
    ) {}

    enqueue(item: Item): void {
        this.items.push(item);
    }

    start(): void {
        if (this.stopped) {
            return;
        }
        if (this.running) {
            return;
        }

        this.running = true;
        void this.run();
    }

    close(): Promise<void> {
        this.stopped = true;
        if (!this.running) {
            this.stoppedResolver?.();
            return this.stoppedPromise;
        }
        if (this.delayTimer) {
            clearTimeout(this.delayTimer);
            this.delayTimer = undefined;
            this.delayResolve?.();
            this.delayResolve = undefined;
        }
        return this.stoppedPromise;
    }

    private async run(): Promise<void> {
        while (!this.stopped) {
            const item = this.items.shift();
            if (!item) {
                await new Promise<void>((resolve: () => void) => {
                    this.delayResolve = resolve;
                    this.delayTimer = setTimeout(resolve, this.emptyDelayMs);
                });
                this.delayTimer = undefined;
                this.delayResolve = undefined;
                continue;
            }

            try {
                await this.processItem(item);
            } catch (err) {
                if (this.stopped) {
                    break;
                }
                if (this.onFailure) {
                    await this.onFailure(item, err);
                }
                if (this.stopped) {
                    break;
                }
                await new Promise<void>((resolve: () => void) => {
                    this.delayResolve = resolve;
                    this.delayTimer = setTimeout(resolve, this.retryDelayMs);
                });
                this.delayTimer = undefined;
                this.delayResolve = undefined;
                if (this.stopped) {
                    break;
                }
                this.enqueue(item);
            }
        }
        this.running = false;
        this.stoppedResolver?.();
    }
}
