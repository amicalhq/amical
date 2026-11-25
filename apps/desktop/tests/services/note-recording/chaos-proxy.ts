import net from "node:net";

/** A TCP proxy that can break connections the way a network does. */
export class ChaosProxy {
  port = 0;
  /** Connections that the client made. */
  connections = 0;
  /** True: new connections are refused. */
  refuse = false;

  private readonly pairs = new Set<{
    client: net.Socket;
    server: net.Socket;
  }>();
  private readonly server: net.Server;

  constructor(private readonly targetPort: () => number) {
    this.server = net.createServer((client) => {
      if (this.refuse) {
        client.destroy();
        return;
      }
      this.connections += 1;
      const server = net.connect(this.targetPort(), "127.0.0.1");
      const pair = { client, server };
      this.pairs.add(pair);
      const close = () => {
        client.destroy();
        server.destroy();
        this.pairs.delete(pair);
      };
      for (const socket of [client, server]) {
        socket.on("error", close);
        socket.on("close", close);
      }
      client.pipe(server);
      server.pipe(client);
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server.listen(0, "127.0.0.1", resolve),
    );
    this.port = (this.server.address() as net.AddressInfo).port;
  }

  /** Closes every connection with a reset. */
  reset(): void {
    for (const { client, server } of this.pairs) {
      client.resetAndDestroy();
      server.resetAndDestroy();
    }
  }

  /** The connections of now stay open, but nothing passes any more. */
  freeze(): void {
    for (const { client, server } of this.pairs) {
      client.unpipe(server);
      server.unpipe(client);
      client.pause();
      server.pause();
    }
  }

  /** What the client sends stays in the network; answers still pass. */
  freezeUpload(): void {
    for (const { client, server } of this.pairs) {
      client.unpipe(server);
      client.pause();
    }
  }

  stop(): void {
    for (const { client, server } of this.pairs) {
      client.destroy();
      server.destroy();
    }
    this.server.close();
  }
}
