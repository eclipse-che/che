/** *******************************************************************
 * copyright (c) 2026 Red Hat, Inc.
 *
 * This program and the accompanying materials are made
 * available under the terms of the Eclipse Public License 2.0
 * which is available at https://www.eclipse.org/legal/epl-2.0/
 *
 * SPDX-License-Identifier: EPL-2.0
 **********************************************************************/
import { expect } from 'chai';
import axios from 'axios';
import { spawn, ChildProcess } from 'child_process';
import { ShellString } from 'shelljs';
import { e2eContainer } from '../../configs/inversify.config';
import { CLASSES } from '../../configs/inversify.types';
import { FACTORY_TEST_CONSTANTS } from '../../constants/FACTORY_TEST_CONSTANTS';
import { ExtensionsView } from '../../pageobjects/ide/ExtensionsView';
import { LoginTests } from '../../tests-library/LoginTests';
import { ProjectAndFileTests } from '../../tests-library/ProjectAndFileTests';
import { WorkspaceHandlingTests } from '../../tests-library/WorkspaceHandlingTests';
import { DriverHelper } from '../../utils/DriverHelper';
import { KubernetesCommandLineToolsExecutor } from '../../utils/KubernetesCommandLineToolsExecutor';
import { RegistryPod, RegistryTestUtil } from '../../utils/RegistryTestUtil';
import { ShellExecutor } from '../../utils/ShellExecutor';
import { Logger } from '../../utils/Logger';
import { ApiUrlResolver } from '../../utils/workspace/ApiUrlResolver';
import { registerRunningWorkspace } from '../MochaHooks';

interface TestWorkspace {
	metadata: { name: string; uid: string };
}

// requires Dev Spaces 3.32+ with CRW-14031 and an empty managed registry; it may initially be disabled.
suite('Publish extensions to the initially empty OpenVSX operand', function (): void {
	const driverHelper: DriverHelper = e2eContainer.get(CLASSES.DriverHelper);
	const shellExecutor: ShellExecutor = e2eContainer.get(CLASSES.ShellExecutor);
	const cluster: KubernetesCommandLineToolsExecutor = e2eContainer.get(CLASSES.KubernetesCommandLineToolsExecutor);
	const loginTests: LoginTests = e2eContainer.get(CLASSES.LoginTests);
	const workspaceHandlingTests: WorkspaceHandlingTests = e2eContainer.get(CLASSES.WorkspaceHandlingTests);
	const projectAndFileTests: ProjectAndFileTests = e2eContainer.get(CLASSES.ProjectAndFileTests);
	const extensionsView: ExtensionsView = e2eContainer.get(CLASSES.ExtensionsView);
	const apiUrlResolver: ApiUrlResolver = e2eContainer.get(CLASSES.ApiUrlResolver);
	const registryTestUtil: RegistryTestUtil = new RegistryTestUtil(shellExecutor, driverHelper);
	// source is the ConfigMap entry; id and title identify the same extension in the editor.
	const extensions: { source: string; id: string; title: string }[] = [
		{ source: 'DavidAnson.vscode-markdownlint', id: 'DavidAnson.vscode-markdownlint', title: 'markdownlint' },
		{ source: 'redhat.vscode-yaml', id: 'redhat.vscode-yaml', title: 'YAML' },
		{ source: 'GitHub.vscode-pull-request-github', id: 'GitHub.vscode-pull-request-github', title: 'GitHub Pull Requests' },
		{
			source: 'https://open-vsx.org/api/llvm-vs-code-extensions/vscode-clangd/0.4.0/file/llvm-vs-code-extensions.vscode-clangd-0.4.0.vsix',
			id: 'llvm-vs-code-extensions.vscode-clangd',
			title: 'clangd'
		},
		{ source: 'ms-python.python@2026.4.0', id: 'ms-python.python', title: 'Python' }
	];
	const publishingTimeout: number = 600000;
	let workspaceName: string = '';
	let workspaceUid: string = '';
	let workspaceNamespace: string = '';
	let originalWorkspaceUids: string[] = [];
	let workspaceCreationAttempted: boolean = false;
	let originalWindowHandle: string = '';
	let originalWindowHandles: string[] = [];

	function getWorkspaces(): TestWorkspace[] {
		const result: ShellString = shellExecutor.executeCommand(
			`oc --request-timeout=30s get devworkspaces -n ${workspaceNamespace} -o json`,
			{ silent: true }
		);
		expect(result.code, result.stderr).to.equal(0);
		const workspaces: { items: TestWorkspace[] } = JSON.parse(result.stdout);
		return workspaces.items;
	}

	async function deleteWorkspaceWithUid(name: string, uid: string): Promise<void> {
		// the proxy uses the current kubeconfig and binds to an available localhost port.
		const proxy: ChildProcess = spawn('oc', ['proxy', '--address=127.0.0.1', '--port=0']);
		try {
			const port: number = await new Promise<number>((resolve, reject): void => {
				let output: string = '';
				const timeout: NodeJS.Timeout = setTimeout((): void => reject(new Error('Timed out starting oc proxy')), 15000);
				proxy.once('error', (err: Error): void => {
					clearTimeout(timeout);
					reject(err);
				});
				proxy.once('exit', (code: number | null): void => {
					clearTimeout(timeout);
					reject(new Error(`oc proxy exited: ${code}`));
				});
				proxy.stdout!.on('data', (chunk: Buffer): void => {
					output += chunk.toString();
					const match: RegExpMatchArray | null = output.match(/Starting to serve on 127\.0\.0\.1:(\d+)/);
					if (match) {
						clearTimeout(timeout);
						resolve(Number(match[1]));
					}
				});
			});
			const path: string = `/apis/workspace.devfile.io/v1alpha2/namespaces/${encodeURIComponent(workspaceNamespace)}/devworkspaces/${encodeURIComponent(name)}`;
			await axios.delete(`http://127.0.0.1:${port}${path}`, {
				data: { apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid } },
				proxy: false,
				timeout: 30000
			});
		} finally {
			proxy.kill();
		}
	}

	// configure the registry once; suiteTeardown restores the saved state even if a later test fails.
	suiteSetup('Save registry configuration and temporarily enable the managed operand', async function (): Promise<void> {
		this.timeout(960000);
		cluster.loginToOcp('admin');
		await registryTestUtil.enable();
	});

	test('Verify the OpenVSX server and database pods are Ready', async function (): Promise<void> {
		this.timeout(660000);
		await registryTestUtil.waitForReadyPods('openvsx-server');
		await registryTestUtil.waitForReadyPods('openvsx-database');
	});

	test('Verify no extensions are configured by default', function (): void {
		// check both the ConfigMap and the database before publishing, so existing extensions are protected.
		registryTestUtil.verifyEmptyRegistry();
	});

	test('Publish extension IDs, a VSIX URL, and a pinned version through extensions.list', function (): void {
		registryTestUtil.publish(extensions);
	});

	test('Verify a new publisher pod reports five successful publications', async function (): Promise<void> {
		this.timeout(publishingTimeout + 60000);
		// retain the last poll for failure diagnostics without printing the publisher log repeatedly.
		let lastPublisherOutput: string = 'No new publisher pod was found';
		try {
			await driverHelper.getDriver().wait(
				async (): Promise<boolean> => {
					await driverHelper.wait(5000);
					// ignore publisher pods left over from earlier runs.
					const publishers: RegistryPod[] = registryTestUtil.getNewPublisherPods();
					for (const publisher of publishers) {
						const logs: ShellString = shellExecutor.executeCommand(
							`oc --request-timeout=30s logs ${publisher.metadata.name} -n ${registryTestUtil.namespace} --all-containers=true --tail=-1`,
							{ silent: true }
						);
						lastPublisherOutput = `${logs.stdout}\n${logs.stderr}`;
						expect(publisher.status?.phase, `Publisher failed:\n${logs.stdout}\n${logs.stderr}`).not.to.equal('Failed');
						// the summary counts the five requested entries; automatically published dependencies are extra.
						if (
							publisher.status?.phase === 'Succeeded' &&
							logs.code === 0 &&
							logs.stdout.includes('=== Done. Total: 5, Success: 5, Failed: 0 ===')
						) {
							Logger.info('OpenVSX publisher completed: Total: 5, Success: 5, Failed: 0');
							return true;
						}
					}
					return false;
				},
				publishingTimeout,
				'The new OpenVSX publisher did not report Total: 5, Success: 5, Failed: 0'
			);
		} catch (err) {
			Logger.error(`OpenVSX publisher output:\n${lastPublisherOutput}`);
			throw err;
		}
	});

	test('Start a workspace and open the editor', async function (): Promise<void> {
		originalWindowHandle = await driverHelper.getDriver().getWindowHandle();
		originalWindowHandles = await driverHelper.getDriver().getAllWindowHandles();
		await loginTests.loginIntoChe();
		// workspaces belong to the logged-in user's namespace, which differs from the Dev Spaces namespace.
		const workspacesApiUrl: string = await apiUrlResolver.getWorkspacesApiUrl();
		workspaceNamespace = workspacesApiUrl.split('/namespace/')[1].split('/')[0];
		// record existing UIDs so a pre-existing workspace cannot be claimed by this test.
		originalWorkspaceUids = getWorkspaces().map((workspace: TestWorkspace): string => workspace.metadata.uid);
		workspaceCreationAttempted = true;
		await workspaceHandlingTests.createAndOpenWorkspaceFromGitRepository(
			FACTORY_TEST_CONSTANTS.TS_SELENIUM_FACTORY_GIT_REPO_URL || 'https://github.com/crw-qe/python-hello-world'
		);
		await workspaceHandlingTests.obtainWorkspaceNameFromStartingPage();
		workspaceName = WorkspaceHandlingTests.getWorkspaceName();
		expect(workspaceName, 'Workspace name was not detected').not.empty;
		const workspace: TestWorkspace | undefined = getWorkspaces().find(
			(item: TestWorkspace): boolean => item.metadata.name === workspaceName
		);
		expect(workspace, `Workspace ${workspaceName} was not found`).not.undefined;
		expect(originalWorkspaceUids, 'The test must create a new workspace').not.to.include(workspace!.metadata.uid);
		workspaceUid = workspace!.metadata.uid;
		registerRunningWorkspace(workspaceName);
		await projectAndFileTests.waitWorkspaceReadinessForCheCodeEditor();
		await projectAndFileTests.performTrustDialogs();
		await extensionsView.openExtensionsView();
	});

	// register one named Mocha test per extension while the suite is loaded.
	// the callbacks run later, after the workspace-start test above, and each gets its own report result.
	for (const extension of extensions) {
		test(`Find ${extension.id} in the editor Extensions view`, async function (): Promise<void> {
			await extensionsView.searchExtensionById(extension.id);
			await extensionsView.waitForExtensionInSearchResults(extension.title);
		});
	}

	suiteTeardown('Restore the original cluster state even after a failed test or cleanup step', async function (): Promise<void> {
		this.timeout(1200000);
		const failures: Error[] = [];
		// collect failures so workspace or browser cleanup cannot prevent registry restoration.
		const attempt: (title: string, cleanup: () => void | Promise<void>) => Promise<void> = async (title, cleanup): Promise<void> => {
			Logger.info(title);
			try {
				await cleanup();
			} catch (err) {
				failures.push(new Error(`${title}: ${err instanceof Error ? err.message : String(err)}`));
			}
		};
		await attempt('Delete the test workspace', async (): Promise<void> => {
			if (workspaceCreationAttempted) {
				if (!workspaceUid) {
					throw new Error('Cannot identify the test workspace for cleanup; check for a workspace created during startup');
				}
				const workspace: TestWorkspace | undefined = getWorkspaces().find(
					(item: TestWorkspace): boolean => item.metadata.uid === workspaceUid
				);
				if (workspace) {
					// the UID precondition prevents deletion if a different workspace takes the same name.
					await deleteWorkspaceWithUid(workspaceName, workspaceUid);
					await driverHelper.getDriver().wait(
						async (): Promise<boolean> => {
							await driverHelper.wait(2000);
							return !getWorkspaces().some((item: TestWorkspace): boolean => item.metadata.uid === workspaceUid);
						},
						120000,
						'Test workspace was not deleted'
					);
				}
				expect(
					getWorkspaces().some((item: TestWorkspace): boolean => item.metadata.uid === workspaceUid),
					'Test workspace was not deleted'
				).false;
			}
		});
		await attempt('Unregister the workspace', (): void => registerRunningWorkspace(''));
		await attempt('Restore and verify registry configuration and contents', async (): Promise<void> => registryTestUtil.restore());
		await attempt('Close test-created editor tabs', async (): Promise<void> => {
			if (originalWindowHandles.includes(originalWindowHandle)) {
				// preserve tabs that existed before this test and return to the original window.
				for (const handle of await driverHelper.getDriver().getAllWindowHandles()) {
					if (!originalWindowHandles.includes(handle)) {
						await driverHelper.getDriver().switchTo().window(handle);
						await driverHelper.getDriver().close();
					}
				}
				await driverHelper.getDriver().switchTo().window(originalWindowHandle);
			}
		});
		if (failures.length > 0) {
			throw new AggregateError(failures, failures.map((failure: Error): string => failure.message).join('\n'));
		}
	});
});
