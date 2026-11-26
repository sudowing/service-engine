import { expect } from "chai";
import "mocha";

// scripts/test-databases.mjs: the cross-platform (macOS / Linux / Windows)
// local database helper. Only Apple's runtime is exercised end to end in this
// repo's environment, so the per-runtime / per-OS commands are pinned here.

describe("scripts/test-databases", () => {
  let tdb: any;
  let saved: string | undefined;

  before(async () => {
    tdb = await import("../../scripts/test-databases.mjs");
  });
  beforeEach(() => {
    saved = process.env.CONTAINER_CLI;
    delete process.env.CONTAINER_CLI;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CONTAINER_CLI;
    else process.env.CONTAINER_CLI = saved;
  });

  const db = (name: string) => tdb.DATABASES.find((d) => d.name === name);

  it("prefers Apple's runtime on macOS, then docker, then podman", () => {
    expect(tdb.preferredRuntimes("darwin")).to.deep.equal([
      "container",
      "docker",
      "podman",
    ]);
    expect(tdb.preferredRuntimes("linux")).to.deep.equal(["docker", "podman"]);
    expect(tdb.preferredRuntimes("win32")).to.deep.equal(["docker", "podman"]);
  });

  it("builds `run` arguments for each runtime", () => {
    expect(tdb.runArgs("docker", db("se-mysql"), "x64")).to.deep.equal([
      "run",
      "-d",
      "--name",
      "se-mysql",
      "-p",
      "13306:3306",
      "-m",
      "2g",
      "-e",
      "MYSQL_ROOT_PASSWORD=sepass",
      "-e",
      "MYSQL_DATABASE=se",
      "docker.io/library/mysql:8.4",
    ]);
    // Apple's runtime: upper-case memory unit
    expect(tdb.runArgs("container", db("se-mysql"), "arm64")).to.include("2G");
  });

  it("emulates amd64-only images on non-x64 hosts, per runtime", () => {
    const pg = db("se-pg");
    expect(tdb.runArgs("container", pg, "arm64")).to.include.members([
      "--arch",
      "amd64",
      "--rosetta",
    ]);
    for (const runtime of ["docker", "podman"]) {
      const args = tdb.runArgs(runtime, pg, "arm64");
      expect(
        args.slice(args.indexOf("--platform"), args.indexOf("--platform") + 2)
      ).to.deep.equal(["--platform", "linux/amd64"]);
    }
    // x64 hosts (Linux / Windows / Intel Macs) run them natively
    expect(tdb.runArgs("docker", pg, "x64")).to.not.include("--platform");
    // multi-arch images never get emulation flags
    expect(tdb.runArgs("docker", db("se-oracle"), "arm64")).to.not.include(
      "--platform"
    );
  });

  it("uses each runtime's remove and status commands", () => {
    expect(tdb.commands("container").remove("se-pg")).to.deep.equal([
      "delete",
      "--force",
      "se-pg",
    ]);
    for (const runtime of ["docker", "podman"]) {
      expect(tdb.commands(runtime).remove("se-pg")).to.deep.equal([
        "rm",
        "-f",
        "se-pg",
      ]);
      expect(tdb.commands(runtime).status).to.deep.equal([
        "ps",
        "-a",
        "--filter",
        "name=se-",
      ]);
    }
    expect(tdb.commands("container").status).to.deep.equal(["list", "--all"]);
  });

  describe("detectRuntime", () => {
    const probe =
      (available: string[]) =>
      (cli: string): any =>
        available.includes(cli)
          ? { status: 0 }
          : { error: new Error("ENOENT") };

    it("picks the first available runtime for the OS", () => {
      expect(
        tdb.detectRuntime("darwin", probe(["docker", "container"]))
      ).to.equal("container");
      expect(tdb.detectRuntime("darwin", probe(["podman"]))).to.equal("podman");
      expect(tdb.detectRuntime("linux", probe(["podman", "docker"]))).to.equal(
        "docker"
      );
      expect(tdb.detectRuntime("win32", probe(["podman"]))).to.equal("podman");
    });

    it("honours CONTAINER_CLI", () => {
      process.env.CONTAINER_CLI = "podman";
      expect(
        tdb.detectRuntime("darwin", probe(["container", "podman"]))
      ).to.equal("podman");
      expect(() => tdb.detectRuntime("darwin", probe(["container"]))).to.throw(
        /CONTAINER_CLI=podman is not available/
      );
    });

    it("explains what to install when nothing is available", () => {
      expect(() => tdb.detectRuntime("win32", probe([]))).to.throw(
        /install docker, podman/
      );
    });
  });
});
