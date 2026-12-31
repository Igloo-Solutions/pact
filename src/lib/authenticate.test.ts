import { beforeEach,describe,it,expect,vi } from "vitest";
import { createApiKeyMaterial } from "./credentials";
import { checkSectionAccess } from "./security";
const store=vi.hoisted(()=>({findActiveKey:vi.fn(),touchKey:vi.fn()}));
const accounts=vi.hoisted(()=>({loadUserById:vi.fn(),sessionFromHeaders:vi.fn()}));
const db=vi.hoisted(()=>({query:vi.fn()}));
vi.mock("@/modules/db",()=>({database:()=>db}));
vi.mock("@/modules/credentials/store",()=>store);
vi.mock("@/modules/accounts/sessions",()=>accounts);
vi.mock("./env",()=>({env:()=>({API_KEY_PEPPER:"synthetic-pepper-for-unit-tests-only"})}));
import { authenticateRequest } from "./authenticate";
const storedKey=(material:{keyId:string;secretHash:string},extra:Record<string,unknown>={})=>({id:1,keyId:material.keyId,secretHash:material.secretHash,createdBy:7,scopes:["wiki:read","wiki:write","wiki:publish"],sectionScopes:[],boardIds:[],agentId:null,expiresAt:null,revokedAt:null,lastUsedAt:null,createdAt:"",updatedAt:"",name:"k",...extra});
const sponsor=(extra:Record<string,unknown>={})=>({id:7,email:"s@synthetic.invalid",role:"reader",disabled:false,displayName:null,avatar:null,handle:null,sectionScopes:[],createdAt:"",updatedAt:"",...extra});
describe("stored grants and sponsor authority",()=>{
    beforeEach(()=>{vi.resetAllMocks();store.touchKey.mockResolvedValue(undefined);});
    it("intersects stored grants with the current sponsor and preserves an empty section allowlist",async()=>{
        const material=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
        store.findActiveKey.mockResolvedValue(storedKey(material));
        accounts.loadUserById.mockResolvedValue(sponsor());
        const actor=await authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}}));
        expect(actor?.scopes).toEqual(["wiki:read"]);expect(actor?.sectionScopes).toEqual([]);expect(checkSectionAccess(actor,"documentation").allowed).toBe(false);
    });
    it("rejects expired keys and disabled sponsors",async()=>{
        const material=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
        store.findActiveKey.mockResolvedValue(storedKey(material,{scopes:["wiki:read"],sectionScopes:["documentation"],expiresAt:"2020-01-01T00:00:00Z"}));
        const request=()=>new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}});
        expect(await authenticateRequest(request())).toBeNull();
        expect(store.touchKey).not.toHaveBeenCalled();
        store.findActiveKey.mockResolvedValue(storedKey(material,{scopes:["wiki:read"],sectionScopes:["documentation"]}));accounts.loadUserById.mockResolvedValue(sponsor({role:"admin",disabled:true}));
        expect(await authenticateRequest(request())).toBeNull();
    });
    it("rejects a key whose sponsor account was deleted",async()=>{
        const material=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
        store.findActiveKey.mockResolvedValue(storedKey(material,{createdBy:null}));
        expect(await authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}}))).toBeNull();
    });
    it("rejects disabled sessions without constructing a principal",async()=>{
        accounts.sessionFromHeaders.mockResolvedValue({user:sponsor({role:"admin",disabled:true}),sid:"s",exp:0});
        expect(await authenticateRequest(new Request("http://localhost"))).toBeNull();
    });
    it("authenticates concurrent requests without rewriting grant relations",async()=>{
        const material=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
        store.findActiveKey.mockResolvedValue(storedKey(material,{scopes:["wiki:read"],sectionScopes:["documentation"]}));
        accounts.loadUserById.mockResolvedValue(sponsor());
        const actors=await Promise.all(Array.from({length:8},()=>authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}}))));
        expect(actors.every(actor=>actor?.sectionScopes.join() === "documentation")).toBe(true);
        expect(store.touchKey).toHaveBeenCalledTimes(8);
        expect(store.touchKey).toHaveBeenCalledWith(1);
        expect(db.query).not.toHaveBeenCalled();
    });
    it("keeps telemetry failure separate from credential and sponsor checks",async()=>{
        const material=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
        store.findActiveKey.mockResolvedValue(storedKey(material,{scopes:["wiki:read"]}));accounts.loadUserById.mockResolvedValue(sponsor());
        store.touchKey.mockRejectedValue(new Error("synthetic telemetry failure"));
        const warning=vi.spyOn(console,"warn").mockImplementation(()=>{});
        try {
            const actor=await authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}}));
            expect(actor?.scopes).toEqual(["wiki:read"]);
            expect(warning).toHaveBeenCalledWith("API key last-used timestamp could not be recorded");
            store.touchKey.mockClear();
            const invalid=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
            expect(await authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${invalid.token}`}}))).toBeNull();
            expect(store.touchKey).not.toHaveBeenCalled();
        } finally { warning.mockRestore(); }
    });
    it("keeps agent keys bound to an active agent identity",async()=>{
        const material=createApiKeyMaterial("synthetic-pepper-for-unit-tests-only");
        store.findActiveKey.mockResolvedValue(storedKey(material,{scopes:["wiki:read"],agentId:"11111111-2222-4333-8444-555555555555"}));accounts.loadUserById.mockResolvedValue(sponsor());
        db.query.mockResolvedValue({rows:[{disabled:true}]});
        expect(await authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}}))).toBeNull();
        db.query.mockResolvedValue({rows:[{disabled:false}]});
        expect((await authenticateRequest(new Request("http://localhost/mcp",{headers:{authorization:`Bearer ${material.token}`}})))?.agentId).toBe("11111111-2222-4333-8444-555555555555");
    });
});
