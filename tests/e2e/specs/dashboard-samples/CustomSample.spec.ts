/** *******************************************************************
 * copyright (c) 2026 Red Hat, Inc.
 *
 * This program and the accompanying materials are made
 * available under the terms of the Eclipse Public License 2.0
 * which is available at https://www.eclipse.org/legal/epl-2.0/
 *
 * SPDX-License-Identifier: EPL-2.0
 **********************************************************************/

import { ViewSection } from 'monaco-page-objects';
import { registerRunningWorkspace } from '../MochaHooks';
import { LoginTests } from '../../tests-library/LoginTests';
import { e2eContainer } from '../../configs/inversify.config';
import { CLASSES, TYPES } from '../../configs/inversify.types';
import { WorkspaceHandlingTests } from '../../tests-library/WorkspaceHandlingTests';
import { ProjectAndFileTests } from '../../tests-library/ProjectAndFileTests';
import { BASE_TEST_CONSTANTS } from '../../constants/BASE_TEST_CONSTANTS';
import { TIMEOUT_CONSTANTS } from '../../constants/TIMEOUT_CONSTANTS';
import { BrowserTabsUtil } from '../../utils/BrowserTabsUtil';
import { ShellExecutor } from '../../utils/ShellExecutor';
import { KubernetesCommandLineToolsExecutor } from '../../utils/KubernetesCommandLineToolsExecutor';
import { ITestWorkspaceUtil } from '../../utils/workspace/ITestWorkspaceUtil';
import { Dashboard } from '../../pageobjects/dashboard/Dashboard';
import { CreateWorkspace } from '../../pageobjects/dashboard/CreateWorkspace';
import { Logger } from '../../utils/Logger';
import { expect } from 'chai';
import { ShellString } from 'shelljs';

const customSampleName: string = 'Custom Quarkus Sample';
const customSampleConfigMapName: string = 'custom-samples';
const customSampleProjectName: string = 'quarkus-api-example-public';
const devSpacesNamespace: string = 'openshift-devspaces';

const customSamplesConfigMap: string = `apiVersion: v1
kind: ConfigMap
metadata:
  name: ${customSampleConfigMapName}
  namespace: ${devSpacesNamespace}
  labels:
    app.kubernetes.io/part-of: che.eclipse.org
    app.kubernetes.io/component: getting-started-samples
data:
  custom.json: |
    [
      {
        "displayName": "${customSampleName}",
        "description": "Custom sample used for test purposes",
        "tags": ["Java", "Quarkus"],
        "url": "https://github.com/crw-qe/${customSampleProjectName}",
        "icon": {
          "mediatype": "image/png",
          "base64data": ""
        }
      }
    ]
`;

suite(`The ${customSampleName} userstory ${BASE_TEST_CONSTANTS.TEST_ENVIRONMENT}`, function (): void {
	const projectAndFileTests: ProjectAndFileTests = e2eContainer.get(CLASSES.ProjectAndFileTests);
	const workspaceHandlingTests: WorkspaceHandlingTests = e2eContainer.get(CLASSES.WorkspaceHandlingTests);
	const loginTests: LoginTests = e2eContainer.get(CLASSES.LoginTests);
	const browserTabsUtil: BrowserTabsUtil = e2eContainer.get(CLASSES.BrowserTabsUtil);
	const testWorkspaceUtil: ITestWorkspaceUtil = e2eContainer.get(TYPES.WorkspaceUtil);
	const dashboard: Dashboard = e2eContainer.get(CLASSES.Dashboard);
	const createWorkspace: CreateWorkspace = e2eContainer.get(CLASSES.CreateWorkspace);
	const shellExecutor: ShellExecutor = e2eContainer.get(CLASSES.ShellExecutor);
	const kubernetesCommandLineToolsExecutor: KubernetesCommandLineToolsExecutor = e2eContainer.get(
		CLASSES.KubernetesCommandLineToolsExecutor
	);

	let projectSection: ViewSection;

	suiteSetup('Login', async function (): Promise<void> {
		await loginTests.loginIntoChe();
	});

	test('Create a ConfigMap holding a custom samples definition', function (): void {
		kubernetesCommandLineToolsExecutor.loginToOcp();

		const applyConfigMapOutput: ShellString = kubernetesCommandLineToolsExecutor.applyWithoutNamespace(customSamplesConfigMap);
		expect(applyConfigMapOutput.code).equals(0);
		expect(applyConfigMapOutput.stdout, 'The custom samples ConfigMap was not created').to.contain(
			`configmap/${customSampleConfigMapName}`
		);
	});

	test('Check the custom sample is displayed on the "Create Workspace" page', async function (): Promise<void> {
		await dashboard.openDashboard();
		await dashboard.clickCreateWorkspaceButton();
		await createWorkspace.waitPage();

		const isCustomSamplePresent: boolean = await createWorkspace.waitSamplePresence(
			customSampleName,
			TIMEOUT_CONSTANTS.TS_COMMON_DASHBOARD_WAIT_TIMEOUT
		);
		expect(isCustomSamplePresent, `The "${customSampleName}" sample is not displayed among the samples`).to.be.true;
	});

	test(`Create and open new workspace, sample:${customSampleName}`, async function (): Promise<void> {
		await workspaceHandlingTests.createAndOpenWorkspace(customSampleName);
	});

	test('Obtain workspace name from workspace loader page', async function (): Promise<void> {
		await workspaceHandlingTests.obtainWorkspaceNameFromStartingPage();
	});

	test('Register running workspace', function (): void {
		registerRunningWorkspace(WorkspaceHandlingTests.getWorkspaceName());
	});

	test('Wait workspace readiness', async function (): Promise<void> {
		await projectAndFileTests.waitWorkspaceReadinessForCheCodeEditor();
	});

	test('Check a project folder has been created', async function (): Promise<void> {
		projectSection = await projectAndFileTests.getProjectViewSession();
		expect(await projectAndFileTests.getProjectTreeItem(projectSection, customSampleProjectName), 'Project folder was not imported').not
			.undefined;
	});

	test('Accept the project as a trusted one', async function (): Promise<void> {
		await projectAndFileTests.performTrustDialogs();
	});

	test('Stop and delete the workspace by API', async function (): Promise<void> {
		await testWorkspaceUtil.stopAndDeleteWorkspaceByName(WorkspaceHandlingTests.getWorkspaceName());
		registerRunningWorkspace('');
	});

	test('Remove the ConfigMap with the custom samples definition', function (): void {
		const deleteConfigMapOutput: ShellString = shellExecutor.executeCommand(
			`oc delete configmap ${customSampleConfigMapName} -n ${devSpacesNamespace} --ignore-not-found=true`
		);
		expect(deleteConfigMapOutput.code, 'The custom samples ConfigMap was not deleted').equals(0);
	});

	test('Check the custom sample is no longer displayed and the default samples list is restored', async function (): Promise<void> {
		await dashboard.openDashboard();
		await dashboard.clickCreateWorkspaceButton();
		await createWorkspace.waitPage();

		const isCustomSampleAbsent: boolean = await createWorkspace.waitSampleAbsence(
			customSampleName,
			TIMEOUT_CONSTANTS.TS_COMMON_DASHBOARD_WAIT_TIMEOUT
		);
		expect(isCustomSampleAbsent, `The "${customSampleName}" sample is still displayed among the samples`).to.be.true;

		const isDefaultSamplePresent: boolean = await createWorkspace.waitSamplePresence(
			BASE_TEST_CONSTANTS.TS_SELENIUM_DASHBOARD_SAMPLE_NAME,
			TIMEOUT_CONSTANTS.TS_COMMON_DASHBOARD_WAIT_TIMEOUT
		);
		expect(isDefaultSamplePresent, 'The default samples list has not been restored').to.be.true;
	});

	suiteTeardown('Open dashboard and close all other tabs', async function (): Promise<void> {
		await dashboard.openDashboard();
		await browserTabsUtil.closeAllTabsExceptCurrent();
	});

	suiteTeardown('Stop and delete the workspace by API', async function (): Promise<void> {
		try {
			await testWorkspaceUtil.stopAndDeleteWorkspaceByName(WorkspaceHandlingTests.getWorkspaceName());
		} catch (e) {
			Logger.error(`Cannot delete the workspace by API: ${e}`);
		}
	});

	suiteTeardown('Remove the ConfigMap with the custom samples definition', function (): void {
		shellExecutor.executeCommand(`oc delete configmap ${customSampleConfigMapName} -n ${devSpacesNamespace} --ignore-not-found=true`);
	});

	suiteTeardown('Unregister running workspace', function (): void {
		registerRunningWorkspace('');
	});
});
