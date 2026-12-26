async () => {
    const assert = (ok, label) => { if (!ok) throw Error(label); };
    const wait = async (test, label) => {
        for (let i=0; i<500; i++) {
            if (test()) return;
            await new Promise(resolve => setTimeout(resolve,20));
        }
        throw Error(label);
    };
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");
    async function paint(color) {
        ctx.fillStyle = color;
        ctx.fillRect(0,0,120,80);
        return new Promise(resolve => canvas.toBlob(resolve));
    }
    const red = await paint("red"), blue = await paint("blue");
    const results = [];
    const encode = HTMLCanvasElement.prototype.toBlob;
    for (const count of [1000,5000]) {
        let late;
        HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
            if (this.width !== 120 || this.height !== 80)
                return encode.call(this, callback, ...args);
            HTMLCanvasElement.prototype.toBlob = encode;
            return encode.call(this, blob => { late = () => callback(blob); }, ...args);
        };
        const el = document.createElement("animate-fx");
        el.draftContext = {owner:"timeline",project:String(count)};
        el.loadingMode = "progressive";
        el.project = {
            frameCount:count, fps:10, width:120, height:80, revision:"v1", metadata:{title:"test"},
            getFrame(i, signal) {
                if (i===0 || i>=count-2) return {image:i===count-1 ? blue : red, background:"#ffffff"};
                return new Promise((resolve,reject) => {
                    signal.addEventListener("abort", () => reject(signal.reason), {once:true});
                });
            }
        };
        document.body.append(el);
        const root = el.shadowRoot;
        const strip = root.getElementById("frames-strip");
        const thumbs = () => [...strip.querySelectorAll(".frame-thumb")];
        const at = i => strip.querySelector('[data-index="'+i+'"]');
        const key = (key,shiftKey=false) => strip.dispatchEvent(new KeyboardEvent("keydown", {
            key,code:key,bubbles:true,composed:true,shiftKey
        }));
        const pixels = root.getElementById("draw-canvas").getContext("2d");
        const pixel = (out,channel) => out.getImageData(60,40,1,1).data[channel];
        await wait(() => el.editable && late && at(0),"start");
        const nodes = new Set(thumbs());
        assert(el.frameCount===count && el.currentFrame===0 && pixel(pixels,0)===255,"first canvas");
        assert(strip.scrollWidth===count*59-5,"extent");
        assert(nodes.size===Math.ceil(strip.clientWidth/59)+9,"bounded slots");
        results.push({count,width:strip.clientWidth,slots:nodes.size});
        strip.focus();
        const unchanged = at(5);
        strip.scrollLeft = 59*6;
        strip.dispatchEvent(new Event("scroll"));
        assert(at(5)===unchanged && !at(0),"overlap retained");
        for (const position of [0.85,0.03,0.60,0.2,0.99,0]) {
            strip.scrollLeft = strip.scrollWidth * position;
            strip.dispatchEvent(new Event("scroll"));
            assert(thumbs().every(img => nodes.has(img)) && thumbs().length===nodes.size,"pool reused");
            for (const img of thumbs()) {
                assert(img.nextElementSibling.textContent===img.dataset.index,"number");
                assert(!img.hasAttribute("src"),"no stale pixels in placeholder");
            }
        }
        key("End");
        await wait(() => el.currentFrame===count-1 && el.editable && at(count-1)?.naturalWidth,"last");
        const last = at(count-1);
        assert(nodes.has(last) && last.classList.contains("current") && pixel(pixels,2)===255,"last canvas");
        assert(root.activeElement===strip && strip.getAttribute("aria-activedescendant")===last.parentElement.id,
            "focus follows active frame");
        late();
        await new Promise(resolve => setTimeout(resolve,100));
        ctx.drawImage(last,0,0);
        assert(pixel(ctx,2)===255 && thumbs().filter(img => img.hasAttribute("src")).length===1,
            "late result ignored");
        key("ArrowLeft");
        await wait(() => el.currentFrame===count-2 && el.editable,"previous");
        assert(pixel(pixels,0)===255,"previous pixels");
        key("ArrowRight");
        await wait(() => el.currentFrame===count-1 && el.editable,"next");
        strip.style.width = "236px";
        await wait(() => thumbs().length===13,"resize");
        assert(at(count-1)?.classList.contains("current") && strip.scrollLeft + strip.clientWidth >= strip.scrollWidth-1,
            "last frame stays visible on resize");
        key("Home");
        await wait(() => el.currentFrame===0 && el.editable && at(0)?.naturalWidth,"home");
        assert(strip.scrollLeft===0 && pixel(pixels,0)===255,"home pixels");
        assert(root.activeElement===strip && at(0).classList.contains("current"),"focus after resize");
        el.remove();
    }
    assert(results[0].slots===results[1].slots,"same size");
    return results;
}
