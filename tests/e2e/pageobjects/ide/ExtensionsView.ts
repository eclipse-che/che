/** *******************************************************************
 * copyright (c) 2025-2026 Red Hat, Inc.
 *
 * This program and the accompanying materials are made
 * available under the terms of the Eclipse Public License 2.0
 * which is available at https://www.eclipse.org/legal/epl-2.0/
 *
 * SPDX-License-Identifier: EPL-2.0
 **********************************************************************/
import { inject, injectable } from 'inversify';
import { CLASSES } from '../../configs/inversify.types';
import { By, error, Key, WebElement } from 'selenium-webdriver';
import { ActivityBar, ExtensionsViewItem, ExtensionsViewSection, SideBarView, ViewControl } from 'monaco-page-objects';
import { DriverHelper } from '../../utils/DriverHelper';
import { Logger } from '../../utils/Logger';
import { ViewsMoreActionsButton } from './ViewsMoreActionsButton';
import { TIMEOUT_CONSTANTS } from '../../constants/TIMEOUT_CONSTANTS';
import { CheCodeLocatorLoader } from './CheCodeLocatorLoader';

@injectable()
export class ExtensionsView {
	private static readonly EXTENSIONS_VIEW: By = By.css('.extensions-viewlet');
	private static readonly MENU_ITEM: By = By.css('.context-view .monaco-menu .action-item');
	private static readonly SEARCH_BOX: By = By.css('input.monaco-inputbox-input');
	private static readonly SEARCH_EDITOR: By = By.css('.monaco-editor[data-uri="extensions:searchinput"]');
	private static readonly SEARCH_TEXT: By = By.css('.view-lines');
	private static readonly CLEAR_SEARCH_BUTTON: By = By.css('[aria-label="Clear Extensions Search Results"]');

	constructor(
		@inject(CLASSES.DriverHelper)
		private readonly driverHelper: DriverHelper,
		@inject(CLASSES.ViewsMoreActionsButton)
		private readonly viewsMoreActionsButton: ViewsMoreActionsButton,
		@inject(CLASSES.CheCodeLocatorLoader)
		private readonly locatorLoader: CheCodeLocatorLoader
	) {}

	async openExtensionsView(): Promise<void> {
		Logger.debug();

		const viewCtrl: ViewControl | undefined = await new ActivityBar().getViewControl('Extensions');
		await viewCtrl?.openView();

		const extensionsViewVisible: boolean = await this.driverHelper.waitVisibilityBoolean(ExtensionsView.EXTENSIONS_VIEW);

		if (!extensionsViewVisible) {
			throw new Error('Extensions view could not be opened');
		}
	}

	async openMoreActionsMenu(): Promise<void> {
		Logger.debug();

		await this.viewsMoreActionsButton.clickViewsMoreActionsButton();
		await this.viewsMoreActionsButton.waitForContextMenu();
	}

	/**
	 * search by exact extension ID using Monaco's native text input.
	 */
	async searchExtensionById(extensionId: string): Promise<void> {
		Logger.debug(extensionId);
		const view: WebElement = await this.driverHelper.waitVisibility(ExtensionsView.EXTENSIONS_VIEW);
		const searchEditor: WebElement = await view.findElement(ExtensionsView.SEARCH_EDITOR);
		const searchText: WebElement = await searchEditor.findElement(ExtensionsView.SEARCH_TEXT);
		await this.clearExtensionSearch(view, searchText);

		// clicking the visible editor gives its native text input focus.
		await searchEditor.click();
		const activeField: WebElement = await this.driverHelper.getDriver().switchTo().activeElement();
		if ((await activeField.getAttribute('aria-label')) !== 'Search Extensions in Marketplace') {
			throw new Error('The Extensions search input was not focused');
		}
		const query: string = `@id:${extensionId}`;
		await this.driverHelper.getDriver().actions().sendKeys(query).perform();
		// read the rendered text because the native editor has no regular input value to check.
		await this.driverHelper
			.getDriver()
			.wait(
				async (): Promise<boolean> => (await searchText.getAttribute('textContent')).replace(/\s/g, '') === query,
				TIMEOUT_CONSTANTS.TS_DIALOG_WINDOW_DEFAULT_TIMEOUT,
				`The Extensions search editor did not receive ${query}`
			);
	}

	/**
	 * wait for an extension's display title in the current search results.
	 */
	async waitForExtensionInSearchResults(extensionTitle: string): Promise<void> {
		Logger.debug(extensionTitle);
		const view: WebElement = await this.driverHelper.waitVisibility(ExtensionsView.EXTENSIONS_VIEW);
		await this.driverHelper.getDriver().wait(
			async (): Promise<boolean> => {
				try {
					const titles: WebElement[] = await view.findElements(
						this.locatorLoader.webCheCodeLocators.ExtensionsViewSection.itemTitle
					);
					for (const title of titles) {
						if ((await title.getText()).includes(extensionTitle)) {
							return true;
						}
					}
				} catch (err) {
					// new search results replace old rows; retry if a row disappears while reading it.
					if (!(err instanceof error.StaleElementReferenceError)) {
						throw err;
					}
				}
				return false;
			},
			TIMEOUT_CONSTANTS.TS_FIND_EXTENSION_TEST_TIMEOUT,
			`Extension ${extensionTitle} is not available in the Extensions search results`
		);
	}

	/**
	 * get all items in the More Actions menu
	 *
	 * @returns Array of menu item texts
	 */
	async getMoreActionsMenuItems(): Promise<string[]> {
		Logger.debug();

		const menuItems: WebElement[] = await this.driverHelper.getDriver().findElements(ExtensionsView.MENU_ITEM);
		const menuTexts: string[] = [];

		for (const item of menuItems) {
			try {
				const text: string = await item.getText();
				menuTexts.push(text);
			} catch (err) {
				// skip items that cannot be read
			}
		}

		return menuTexts;
	}

	/**
	 * check if a specific item is visible in the More Actions menu
	 *
	 * @param menuItemText Text to check for
	 * @returns True if item is visible
	 */
	async isMoreActionsMenuItemVisible(menuItemText: string): Promise<boolean> {
		Logger.debug(`"${menuItemText}"`);

		const menuItems: string[] = await this.getMoreActionsMenuItems();
		return menuItems.some((item: string): boolean => item.includes(menuItemText));
	}

	async closeMoreActionsMenu(): Promise<void> {
		Logger.debug();

		await this.driverHelper.getDriver().actions().sendKeys(Key.ESCAPE).perform();
		await this.driverHelper.wait(TIMEOUT_CONSTANTS.TS_SELENIUM_DEFAULT_POLLING);
	}

	/**
	 * get names of all installed extensions
	 */
	async getInstalledExtensionNames(): Promise<string[]> {
		Logger.debug();

		await this.openExtensionsView();

		const extensionsView: SideBarView | undefined = await (await new ActivityBar().getViewControl('Extensions'))?.openView();
		if (!extensionsView) {
			throw new Error('Could not open Extensions view');
		}

		const [extensionSection]: ExtensionsViewSection[] = (await extensionsView.getContent().getSections()) as ExtensionsViewSection[];
		if (!extensionSection) {
			throw new Error('Could not find Extensions section');
		}

		// search for installed extensions
		await this.searchInExtensions(extensionSection, '@installed');

		// wait for results to load
		await this.driverHelper.wait(TIMEOUT_CONSTANTS.TS_SELENIUM_DEFAULT_POLLING);

		const installedItems: ExtensionsViewItem[] = await extensionSection.getVisibleItems();
		const extensionNames: string[] = [];

		for (const item of installedItems) {
			try {
				const title: string = await item.getTitle();
				extensionNames.push(title);
			} catch (err) {
				// skip items that cannot be read
			}
		}

		Logger.debug(`Found ${extensionNames.length} installed extensions: ${extensionNames.join(', ')}`);
		return extensionNames;
	}

	private async clearExtensionSearch(view: WebElement, searchText: WebElement): Promise<void> {
		if (!(await searchText.getAttribute('textContent')).trim()) {
			return;
		}
		// the clear button resets Monaco's search model reliably with native text input enabled.
		await view.findElement(ExtensionsView.CLEAR_SEARCH_BUTTON).click();
		await this.driverHelper
			.getDriver()
			.wait(
				async (): Promise<boolean> => (await searchText.getAttribute('textContent')).trim() === '',
				TIMEOUT_CONSTANTS.TS_DIALOG_WINDOW_DEFAULT_TIMEOUT,
				'The previous Extensions search query was not cleared'
			);
	}

	/**
	 * search for extensions using a search term
	 *
	 * @param extensionSection The ExtensionsViewSection to search in
	 * @param searchText Text to search for
	 */
	private async searchInExtensions(extensionSection: ExtensionsViewSection, searchText: string): Promise<void> {
		Logger.debug(`Searching for: "${searchText}"`);

		const enclosingItem: WebElement = extensionSection.getEnclosingElement();

		try {
			const searchField: WebElement = await enclosingItem.findElement(ExtensionsView.SEARCH_BOX);

			// clear existing search
			await this.driverHelper.getDriver().actions().click(searchField).perform();
			await this.driverHelper
				.getDriver()
				.actions()
				.keyDown(Key.CONTROL)
				.sendKeys('a')
				.keyUp(Key.CONTROL)
				.sendKeys(Key.DELETE)
				.perform();

			// enter new search text
			await this.driverHelper.getDriver().actions().sendKeys(searchText).perform();
			await this.driverHelper.wait(TIMEOUT_CONSTANTS.TS_SELENIUM_DEFAULT_POLLING);
		} catch (err) {
			Logger.debug(`Could not interact with search field: ${err}`);
		}
	}
}
