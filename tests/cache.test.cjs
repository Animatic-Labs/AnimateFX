const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../web/frames.js"),"utf8");
const cacheType = createImageBitmap => vm.runInNewContext(source + "\nAnimateFXImageCache", {createImageBitmap});

for (const [width,height,limit] of [[120,80,6],[3000,2000,4]]) {
    test("image budget and active priority " + width, () => {
        const Cache = cacheType();
        const keys = Array.from({length:50}, () => ({}));
        const active = keys.slice(0,3);
        const cache = new Cache(() => "small", () => active);
        const closed = new Set();
        for (const key of keys) {
            assert.equal(cache.accept({width,height,close() {
                assert(!closed.has(key));
                closed.add(key);
            }}, key, true), true);
            const live = keys.filter(k => cache.get(k));
            assert(live.length <= limit);
            assert(live.length * width * height * 4 <= Cache.maxBytes);
        }
        assert.equal(keys.length - closed.size, limit);
        for (const key of active) assert(cache.get(key));
        assert.equal(cache.thumbnail(keys[4]), "small");
        cache.close();
        cache.close();
        assert.equal(closed.size,keys.length);
    });
}

test("duplicate reads share decoding and a late bitmap is closed", async () => {
    let calls = 0, closed = 0, release;
    const Cache = cacheType(() => new Promise(resolve => {
        calls++;
        release = () => resolve({width:1,height:1,close(){ closed++; }});
    }));
    const cache = new Cache(() => "small", () => []);
    const key = {};
    const jobs = [cache.ensure(key, () => true),cache.ensure(key, () => true)];
    await new Promise(resolve => setImmediate(resolve));
    cache.close();
    release();
    await Promise.all(jobs);
    assert.deepEqual([calls,closed],[1,1]);
    assert(!cache.get(key));
    assert(!cache.thumbnail(key));
});
