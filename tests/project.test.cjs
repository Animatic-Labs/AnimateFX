const test = require("node:test");
const assert = require("node:assert/strict");
const Project = require("../web/project.js");

function fixture() {
    const p = new Project();
    p.reset(["A","B","A"], ["white","black","white"], 1, {editableOriginal:true});
    return p;
}

test("pending decode follows the original across insertion and movement", async () => {
    const p = fixture();
    const b = p.current;
    const pending = p.decode(b.frameId, async src => src);
    assert.equal(p.decodeState(b.frameId), "loading");
    p.insert("empty", true);
    assert.equal(p.at(2), b);
    assert.equal(p.onion[0], b);
    p.move(b.frameId, 0);
    assert.equal(await pending, "B");
    assert.equal(p.decodeState(b.frameId), "ready");
    assert.equal(p.index, 2);
    assert.deepEqual(p.publicationPlan(), {refs:[1,0,-1,2], uploads:["empty"]});
});

test("copies share an immutable image until a stroke, undo restores the entire timeline", () => {
    const p = fixture();
    const b = p.current;
    p.copy();
    p.select(p.at(0).frameId);
    p.paste();
    const copy = p.current;
    assert.notEqual(copy.frameId, b.frameId);
    assert.equal(copy.image, b.image);
    assert.equal(copy.background, "black");
    p.draw("stroke", "white");
    const edited = p.current;
    assert.equal(edited.frameId, copy.frameId);
    assert.notEqual(edited.image.imageId, b.image.imageId);
    assert.equal(p.at(1), b);
    assert.deepEqual(p.publicationPlan().refs, [-1,1,2]);
    p.move(edited.frameId, 2);
    const order = p.ordered();
    p.remove();
    assert.ok(p.undo());
    assert.deepEqual(p.ordered(), order);
    assert.equal(p.current, edited);
    assert.deepEqual(p.onion, [b]);
    p.undo();
    assert.equal(p.index, 0);
    p.undo();
    assert.equal(p.current, copy);
    assert.deepEqual(p.publicationPlan().refs, [1,1,2]);
    p.undo();
    assert.deepEqual(p.publicationPlan().refs, [0,1,2]);
});

test("late results cannot overwrite an edit, restored frame, newer read or new project", async () => {
    for (const change of [p => p.draw("new"), p => {p.remove(); p.undo();},
        p => p.decode(p.current.frameId, async () => "new"), p => p.reset(["x"], ["white"], 0)]) {
        const p = fixture();
        const pending = p.decode(p.current.frameId, async () => "old");
        change(p);
        assert.equal(await pending, null);
    }
    const p = fixture();
    await assert.rejects(p.decode(p.current.frameId, async () => {throw Error("bad PNG");}));
    assert.equal(p.decodeState(p.current.frameId), "error");
});

test("only the last 20 edits can be undone", () => {
    const p = fixture();
    for (let i = 1; i <= 21; i++) p.draw(String(i));
    assert.equal(p.move(p.current.frameId, -1), false);
    for (let i = 0; i < 20; i++) assert.ok(p.undo());
    assert.equal(p.current.image.src, "1");
    assert.equal(p.undo(), false);
});

test("legacy drafts can reuse matching source bytes, a new import cannot", () => {
    const p = fixture();
    p.reset(["B","X","X"], ["black","white","white"], 0, {draft:true});
    assert.deepEqual(p.publicationPlan(), {refs:[1,-1,-1], uploads:["X"]});
    p.reset(["B"], ["black"], 0);
    assert.deepEqual(p.publicationPlan(), {refs:[-1], uploads:["B"]});
});

test("failed encoding is reported only for a live revision of the same project", async () => {
    const p = fixture();
    let errors = 0;
    for (const change of [() => p.undo(), () => p.reset(["A"], ["white"], 0),
        () => p.draw("newer"), () => {}]) {
        const failed = Promise.reject(Error("encode"));
        p.draw(failed);
        p.watchEncoding(() => errors++);
        change();
        await Promise.resolve();
    }
    assert.equal(errors, 1);
});

test("copies and undo share a pending PNG across later edits", async () => {
    const p = fixture();
    const blob = new Blob(["png"], {type:"image/png"});
    const encoded = Promise.resolve(blob);
    p.draw(encoded);
    p.copy();
    p.insert("empty");
    p.paste();
    const plan = p.encodedPlan(async () => null);
    p.draw("newer");
    p.undo();
    assert.equal(p.current.image, p.at(1).image);
    assert.deepEqual(await plan, {refs:[0,-1,-1,2], uploads:[blob]});
});

test("confirmed five-frame snapshot supersedes old indexes through move, paste and undo", () => {
    const p = new Project();
    p.reset(["A","B","C","D","E"], Array(5).fill("white"),2,{editableOriginal:true});
    p.copy();
    p.draw("new");
    const records = p.ordered().map(f => f.image);
    assert.deepEqual(p.publicationPlan(), {refs:[0,1,-1,3,4],uploads:["new"]});
    p.move(p.current.frameId,0);
    p.confirmPublication(records,records.map(r => r.src));
    assert.deepEqual(p.publicationPlan().refs,[2,0,1,3,4]);
    p.insert("empty");
    p.paste();
    assert.deepEqual(p.publicationPlan(), {refs:[2,-1,0,1,3,4],uploads:["C"]});
    p.undo();
    assert.deepEqual(p.publicationPlan().refs,[2,-1,0,1,3,4]);
    p.undo();
    p.undo();
    p.undo();
    assert.deepEqual(p.publicationPlan(), {refs:[0,1,-1,3,4],uploads:["C"]});
    p.confirmPublication([],[]);
    assert.deepEqual(p.publicationPlan().refs,[-1,-2,-3,-4,-5]);
});
