import {
	type Ctx,
	callerKeyOf,
	forbidden,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	callerKey,
	callerOfPrincipal,
	Gives,
	SessionAccess,
	type Things,
	WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { checkMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import type { Access } from "./protocol.ts";

function denied() {
	return forbidden("Browser requires permission to message this session and a working folder on This device.", {
		message: messages.message("denied"),
	});
}

/**
 * Resolve every command from the live session, never from browser or tool arguments. Whoever may message the session's
 * agent may use its browser: the agent does there what they ask, so keeping them from the pane would protect nothing.
 */
export async function browserScope(
	things: Reference<typeof Things>,
	session: SessionId,
	conversation: ConversationKey,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Access> {
	const principal = ctx.principal;
	if (!principal || principal.kind === "server") throw denied();
	if (principal.kind === "worker" && principal.session !== session) throw denied();
	const owner = await things.owner({}, ctx);

	const caller = callerKey(principal);
	const access = await ctx.get(SessionAccess, { session, callerKey: caller });
	const answer = await until(access.answer, (value) => value !== undefined, ctx);
	if (!answer?.ticks.includes(principal.kind === "person" ? "send" : "read")) throw denied();

	const place = await ctx.get(Workspace, { workspace: session });
	const info = place.info.value;
	if (!info.present || !info.parent) throw denied();
	const parent = await ctx.get(WorkspaceKindOf, { workspace: info.parent });
	if (parent.kind.value === null) throw denied();

	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	const main = agent.main.value;
	if (main === null) throw denied();
	if (conversation !== main) {
		const { rows } = await until(agent.subagents, (value) => value !== undefined, ctx);
		if (!rows.some((row) => row.conversation === conversation)) throw denied();
	}
	// Settings reflect a move immediately; the worker's most recent report may still name the old folder.
	const { rows } = await until(agent.settings, (value) => value !== undefined, ctx);
	const chosen = (key: ConversationKey) => rows.find((row) => row.conversation === key)?.location;
	const own = chosen(conversation);
	const primary = chosen(main);
	const location = own !== undefined ? own : primary !== undefined ? primary : agent.location.value;
	if (!location) throw denied();
	const machine = await things.answerOf({ workspace: session, thing: location.machine, callerKey: caller }, ctx);
	const local = machine?.kind === ThisDevice.name;
	if (local) {
		if (!machine.ticks.includes(principal.kind === "worker" ? "work" : "read")) throw denied();
	} else {
		// Another machine: computer use's rule, an agent needs Work there, a person Use.
		const given = machine !== null && machine.implements === Machine.name ? machine : undefined;
		checkMachine(location.machine, callerOfPrincipal(principal), given);
	}
	// Admin: the Pi's owner, or a person with Share (Admin) at the session's place. An agent acts for its session's
	// people, so it counts as Admin where the Pi's owner has Share at the session's place (the owner's own sessions).
	let admin = principal.kind === "person" && principal.person === owner;
	if (!admin) {
		const who = principal.kind === "person" ? caller : callerKeyOf({ kind: "person", person: owner });
		const gives = await ctx.get(Gives, { workspace: info.parent, callerKey: who });
		const answers = await until(gives.answers, (value) => value !== undefined, ctx);
		admin = Object.values(answers).some((given) => given.ticks.includes("share"));
	}
	ctx.abortSignal?.throwIfAborted();
	return {
		// Each session has its own browser: its own profile and Chrome, its conversations' tabs inside it.
		project: session,
		admin,
		conversation: `${session}:${conversation}`,
		folder: location.folder,
		agent: principal.kind === "worker",
		files: local && (principal.kind === "worker" || machine.ticks.includes("use")),
		install: principal.kind === "person" && principal.person === owner,
		...(local ? {} : { machine: location.machine }),
	};
}
