const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const codec = require("../web/ppaaaaa.js");
const scripts = ["frames.js","project.js","frame-loader.js","editor.js","animate-fx.js"].map(file =>
    fs.readFileSync(path.join(__dirname, "../web", file), "utf8")).join("\n");
const api = vm.runInNewContext(scripts + "\nAnimateFXData", {
    HTMLElement:class {}, customElements:{define(){}}, PpaaaaaFormat:codec,
    structuredClone, setTimeout, clearTimeout, Blob, File
});
const metadata = {title:"Мульт",frame_backgrounds:["#ffffff","#000000","#ffffff"]};
const plan = {refs:[1,-1,0],uploads:[new Blob([Uint8Array.of(1)], {type:"image/png"})]};

test("publication passes data, retries just the failed part and checks confirmation", async () => {
    let calls = 0;
    const transport = {
        async begin({metadata,frameCount}) {
            assert.equal(frameCount,3);
            assert.equal(metadata.frameBackgrounds[1],"#000000");
            return {batch:"id"};
        },
        async part({image,index}) {
            assert.equal(index,0);
            assert.equal(image.type,"image/png");
            if (++calls === 1) throw Object.assign(new Error(),{retryable:true});
            return {part:index};
        },
        async finish({frames}) {
            assert.deepEqual(frames,[1,-1,0]);
            return {verifiedFrames:3};
        }
    };
    const result = await api.send(transport,metadata,plan,new AbortController().signal,()=>{});
    assert.equal(result.verifiedFrames,3);
    assert.equal(calls,2);
});

test("no automatic retry of finish, even if response lost", async () => {
    let calls = 0;
    const transport = {
        begin:async () => ({batch:"id"}), part:async () => ({part:0}),
        async finish() { calls++; throw Object.assign(new Error("offline"),{retryable:true}); }
    };
    await assert.rejects(api.send(transport,metadata,plan,new AbortController().signal,()=>{}),/offline/);
    assert.equal(calls,1);
    transport.finish = async () => ({verifiedFrames:2});
    await assert.rejects(api.send(transport,metadata,plan,new AbortController().signal,()=>{}),
        {code:"PUBLISH_FAILED"});
});

test("validate source before reading and stop on stale revision", async () => {
    const source = {width:1,height:1,fps:10,frameCount:2,
        async getFrame() { throw Object.assign(new Error(),{code:"SOURCE_CHANGED"}); }};
    const signal = new AbortController().signal;
    await assert.rejects(api.read(source,false,{maxFrames:1,maxFps:10},signal),{code:"LIMIT_EXCEEDED"});
    await assert.rejects(api.read(source,false,{maxFrames:2,maxFps:10},signal),{code:"SOURCE_CHANGED"});
});

test("different Blobs reuse identical bytes only, including after draft restore", async () => {
    const {match} = vm.runInNewContext(scripts + "\nAnimateFXFrames", {
        HTMLElement:class {}, customElements:{define(){}}, PpaaaaaFormat:codec, Blob
    });
    const data = new Map([[new Blob(["abc"]), 0],[new Blob(["abd"]), -1]]);
    assert.equal(await match(new Blob(["abc"]), data), 0);
    assert.equal(await match(new Blob(["abd"]), data), -1);
    assert.equal(await match(new Blob(["xyz"]), data), null);
});

test("match reuses candidate hashes across maps", async () => {
    const {match} = vm.runInNewContext(scripts + "\nAnimateFXFrames", {
        HTMLElement:class {}, customElements:{define(){}}, PpaaaaaFormat:codec, Blob
    });
    const reads = new Map();
    class CountingBlob extends Blob {
        constructor(parts, key) {
            super(parts);
            this.key = key;
        }
        async arrayBuffer() {
            if (this.key) reads.set(this.key, (reads.get(this.key) || 0) + 1);
            return super.arrayBuffer();
        }
    }
    const data = new Map([
        [new CountingBlob(["aaa"], "a"), 0],
        [new CountingBlob(["aab"], "b"), 1],
        [new CountingBlob(["aac"], "c"), 2],
    ]);
    for (const value of ["aaa", "aab", "aac", "aad"]) {
        await match(new CountingBlob([value], "target"), data);
    }
    for (const key of ["a", "b", "c"]) assert.ok(reads.get(key) <= 2);
});

test("an interrupted begin or permanent part failure never reaches finish", async () => {
    for (const step of ["begin","part"]) {
        const calls = [];
        const transport = {
            async begin() {
                calls.push("begin");
                if (step === "begin") throw Error("offline");
                return {batch:"id"};
            },
            async part() { calls.push("part"); throw Error("offline"); },
            async finish() { calls.push("finish"); }
        };
        await assert.rejects(api.send(transport,metadata,plan,new AbortController().signal,()=>{}),/offline/);
        assert.deepEqual(calls,step === "begin" ? ["begin"] : ["begin","part"]);
    }
});

test("only an authorized edit may accept a different confirmed base revision", async () => {
    let next = "r2";
    const transport = {
        async begin() {return {batch:"id"};},
        async part() {return {part:0};},
        async finish() {return {verifiedFrames:3,baseRevision:next};}
    };
    const send = revision => api.send(transport,metadata,plan,new AbortController().signal,()=>{},revision);
    assert.equal((await send("r1")).baseRevision,"r2");
    assert.equal((await send()).baseRevision,undefined);
    for (next of ["r1","",null," ".repeat(257)]) {
        await assert.rejects(send("r1"), error => error.code === "PUBLISH_FAILED");
    }
});
