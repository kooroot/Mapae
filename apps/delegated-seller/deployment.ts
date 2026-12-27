import {parseActiveDeploymentArtifactJson} from "@mapae/delegation/config";
import artifact from "../../deployments/giwa-sepolia.framework.json";

export const deployment = parseActiveDeploymentArtifactJson(JSON.stringify(artifact));
