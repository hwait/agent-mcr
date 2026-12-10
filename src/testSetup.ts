// Every test file starts with the backend's own list of agents, as the app
// loads it at start (MCR-406). The list is `agents::for_page`, kept equal to
// it by a Rust test (`the_frontends_agent_fixture_is_the_page_list`).
import { setAgents, type AgentInfo } from './utils/agents';
import list from './utils/agents.fixture.json';

setAgents(list as AgentInfo[]);
